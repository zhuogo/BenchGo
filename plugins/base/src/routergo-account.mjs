import { randomUUID } from 'node:crypto';
import { isRouterGo, routerGo } from '../shared/builtin-providers.mjs';
import { routerGoAccountPath, routerGoOrigin, isRouterGoAccountReference, normalizeRouterGoBaseURL, routerGoBaseURLFailure, routerGoAccountTokenReference as tokenRef } from '../shared/routergo-account.mjs';
import { assertSameOrigin, HttpError, readJson, readLimited } from '../shared/http.mjs';
import { discoverRouterGoModels } from './model-providers.mjs';
import { createModelCapabilitySettings } from './model-capability-settings.mjs';
import { createRouterGoModelState, reconcileRouterGoModels } from './routergo-model-sync.mjs';

const namespace = 'llm-pi-ai';
const remotePath = routerGoOrigin + '/api/x/benchgo-auth';
const manualRef = 'ROUTERGO_API_KEY';
const deviceGrant = 'urn:ietf:params:oauth:grant-type:device_code';
const headers = { 'cache-control': 'no-store' };
const validText = (value, limit) => typeof value === 'string' && value.length > 0 && value.length <= limit && !/[\u0000-\u001f\u007f]/u.test(value);
const validSecret = value => validText(value, 4096) && !/\s/u.test(value);
function accountBaseURL(value) {
  const address = normalizeRouterGoBaseURL(value);
  if (!address) throw new HttpError(routerGoBaseURLFailure);
  return address;
}
const syncInterval = 60_000;

function accountIdentity(account, secrets) {
  const id = typeof account?.id === 'number' && Number.isSafeInteger(account.id) ? String(account.id) : account?.id;
  if (!validText(id, 128) || !validText(account?.name, 256) || secrets.some(secret => id.includes(secret) || account.name.includes(secret))) {
    throw new HttpError('RouterGo 返回的账号信息无效', 502);
  }
  const username = account.username;
  return { id, name: account.name,
    ...(validText(username, 256) && !secrets.some(secret => username.includes(secret)) ? { username } : {}),
  };
}

function createConnectionAccount(ctx, providerId, { fetcher, discover, now, modelState, capabilitySettings }) {
  let current, timer, starting = false, lastSync, syncInFlight;
  const lifetime = new AbortController();
  const providerPath = ['providers', providerId];
  const set = (field, value) => ({ op: 'set', path: [...providerPath, field], value });
  const accountFieldOps = (previous, baseURL) => Object.entries({ baseURL, api: previous.api || routerGo.protocol })
    .filter(([field, value]) => previous[field] !== value)
    .map(([field, value]) => set(field, value));
  const document = () => ctx.settings.describe().find(row => row.ns === namespace);
  const profile = doc => doc?.value?.providers?.[providerId];
  const resolve = async ref => ref ? (await ctx.credentials.resolve(ref))?.value : undefined;
  const modelRows = doc => doc?.user?.providers?.[providerId]?.models ?? profile(doc)?.models ?? [];
  const clear = () => { clearTimeout(timer); current = undefined; };
  const expire = (session, seconds) => {
    session.expiresAt = now() + seconds * 1000;
    clearTimeout(timer);
    timer = setTimeout(() => { if (current === session && !session.applying) clear(); }, seconds * 1000);
    timer.unref?.();
  };

  async function remote(path, { input, token, deviceCode, signal } = {}) {
    const timeout = AbortSignal.timeout(12000);
    const outbound = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      const response = await fetcher(remotePath + path, {
        method: input ? 'POST' : 'GET', redirect: 'error', signal: outbound,
        headers: {
          accept: 'application/json',
          ...(input && { 'content-type': 'application/json' }),
          ...(token && { 'X-BenchGo-Account-Proof': token }),
          ...(deviceCode && { 'X-BenchGo-Device-Code': deviceCode }),
        },
        ...(input && { body: JSON.stringify(input) }),
      });
      const body = JSON.parse(new TextDecoder().decode(await readLimited(response, 32768, outbound)));
      return { status: response.status, ok: response.ok, body };
    } catch {
      throw new HttpError('暂时无法联系 RouterGo，请重试', 502);
    }
  }

  async function account(token, apiKey, signal) {
    const { ok, status, body } = await remote('/account', { token, signal });
    if (status === 401 || status === 403) throw new HttpError('RouterGo 账号授权已失效，请重新登录', 401);
    if (!ok) throw new HttpError('暂时无法读取 RouterGo 余额，请重试', 502);
    const { amount, unit } = body?.balance ?? {};
    if (!validText(amount, 64) || !/^-?\d+(?:\.\d+)?$/u.test(amount) || !validText(unit, 32) || [token, apiKey].some(secret => unit.includes(secret))) {
      throw new HttpError('RouterGo 返回的余额格式无效', 502);
    }
    return { account: accountIdentity(body.account, [token, apiKey]), balance: { amount, unit } };
  }

  function requireSession(id) {
    if (!current || current.id !== id || current.expiresAt <= now()) throw new HttpError('RouterGo 授权已过期，请重新登录', 410);
    return current;
  }

  function writableDocument() {
    const doc = document();
    if (!doc || ctx.settings.writable === false) throw new HttpError('模型配置暂不可写入', 503);
    return doc;
  }

  async function modelChanges(doc, models, priorRef) {
    const existing = modelRows(doc);
    const prior = isRouterGoAccountReference(priorRef) ? await modelState.load(priorRef, existing) : { models: [], excluded: [] };
    const protectedIds = new Set([
      ...Object.keys(profile(doc)?.modelOverrides ?? {}),
      ...(await capabilitySettings.list(providerId)).map(row => row.modelId),
    ]);
    return { prior, result: reconcileRouterGoModels(existing, models, prior, protectedIds) };
  }

  async function runSync(ref, baseURL) {
    const key = await resolve(ref);
    if (!key) throw new HttpError('RouterGo 模型同步需要可用的账号凭据', 409);
    const models = await discover(key, lifetime.signal, baseURL).catch(() => { throw new HttpError('暂时无法同步 RouterGo 模型，已保留现有列表', 502); });
    return modelState.lock(ref, async () => {
      lifetime.signal.throwIfAborted();
      const doc = writableDocument();
      const configured = profile(doc);
      if (configured?.apiKeyEnv !== ref || normalizeRouterGoBaseURL(configured.baseURL) !== baseURL || await resolve(ref) !== key) {
        throw new HttpError('RouterGo 地址或凭据已变更，请重新同步', 409);
      }
      const { prior, result } = await modelChanges(doc, models, ref);
      lifetime.signal.throwIfAborted();
      const ops = accountFieldOps(configured, baseURL);
      if (Object.values(result.changes).some(Boolean)) ops.push(set('models', result.next));
      await modelState.commit(ref, prior, result, async () => {
        if (ops.length) await ctx.settings.mutate(namespace, ops, doc.revision);
      });
      return { state: 'synced', ...result.changes };
    });
  }

  async function sync(force = false) {
    const configured = profile(document());
    const ref = configured?.apiKeyEnv;
    if (!isRouterGoAccountReference(ref)) return { state: 'disconnected' };
    const baseURL = accountBaseURL(configured.baseURL);
    if (current?.applying) return { state: 'busy' };
    if (syncInFlight) {
      if (syncInFlight.ref === ref && syncInFlight.baseURL === baseURL) return syncInFlight.promise;
      await syncInFlight.promise.catch(() => {});
      return sync(force);
    }
    if (lastSync?.ref === ref && lastSync.baseURL === baseURL && now() - lastSync.at < (force ? lastSync.error ? 0 : 2000 : syncInterval)) {
      if (lastSync.error) throw lastSync.error;
      return { ...lastSync.result, state: 'recent' };
    }
    const promise = runSync(ref, baseURL).then(result => {
      lastSync = { ref, baseURL, at: now(), result };
      return result;
    }, error => {
      const reason = error instanceof HttpError ? error : new HttpError('RouterGo 模型同步失败，已保留现有列表，请重试', 409);
      lastSync = { ref, baseURL, at: now(), error: reason };
      throw reason;
    });
    syncInFlight = { ref, baseURL, promise };
    try { return await promise; }
    finally { syncInFlight = undefined; }
  }

  async function start(displayName, requestedBaseURL, signal) {
    const previous = profile(writableDocument());
    const baseURL = accountBaseURL(previous ? previous.baseURL : requestedBaseURL);
    const name = displayName?.trim() || routerGo.name;
    if (!validText(name, 128)) throw new HttpError('RouterGo 显示名称无效');
    if (starting || current?.applying) throw new HttpError('正在处理 RouterGo 授权，请稍后重试', 409);
    starting = true;
    try {
      const { ok, body } = await remote('/device', { input: { client_id: 'benchgo' }, signal });
      if (!ok) throw new HttpError('RouterGo 暂时无法启动授权，请重试', 502);
      const { device_code: deviceCode, verification_uri_complete: verification, expires_in: expires, interval } = body ?? {};
      let url;
      try { url = new URL(verification); } catch { throw new HttpError('RouterGo 授权链接无效', 502); }
      if (!validSecret(deviceCode) || url.origin !== routerGoOrigin || url.pathname !== '/benchgo/authorize'
        || url.username || url.password || url.href.includes(deviceCode)
        || !Number.isInteger(expires) || expires < 1 || expires > 1800 || !Number.isInteger(interval) || interval < 1 || interval > 60) {
        throw new HttpError('RouterGo 授权信息无效', 502);
      }
      const session = { id: randomUUID(), deviceCode, interval, nextPollAt: now() + interval * 1000, name, baseURL,
        hadProfile: !!previous, previousRef: previous?.apiKeyEnv };
      current = session;
      expire(session, expires);
      return { id: session.id, verificationURL: url.href, retryAfter: interval };
    } finally { starting = false; }
  }

  async function poll(id, signal) {
    const session = requireSession(id);
    if (session.approved) return session.approved.view;
    const remaining = session.nextPollAt - now();
    if (remaining > 0 || session.polling) return { state: 'pending', retryAfter: Math.max(session.interval, Math.ceil(remaining / 1000)) };
    session.polling = true;
    session.nextPollAt = now() + session.interval * 1000;
    try {
      const { ok, body } = await remote('/token', {
        input: { client_id: 'benchgo', grant_type: deviceGrant }, deviceCode: session.deviceCode, signal,
      });
      requireSession(id);
      if (!ok) {
        if (body?.error === 'access_denied' || body?.error === 'expired_token') {
          clear();
          return { state: body.error === 'access_denied' ? 'denied' : 'expired' };
        }
        if (body?.error === 'slow_down') {
          session.interval += 5;
          session.nextPollAt = now() + session.interval * 1000;
        } else if (body?.error !== 'authorization_pending') throw new HttpError('RouterGo 授权状态暂不可用，请重试', 502);
        return { state: 'pending', retryAfter: session.interval };
      }
      const { api_key: apiKey, access_token: token, token_type: tokenType } = body ?? {};
      if (!validSecret(apiKey) || !validSecret(token) || tokenType !== 'Bearer') throw new HttpError('RouterGo 返回的授权凭据无效', 502);
      const identity = accountIdentity(body.account, [apiKey, token, session.deviceCode]);
      const configured = profile(document());
      const previous = await resolve(configured ? configured.apiKeyEnv || manualRef : undefined);
      requireSession(id);
      const view = { state: 'authorized', account: identity, requireSwitch: !!previous && previous !== apiKey };
      session.approved = { apiKey, token, view };
      delete session.deviceCode;
      expire(session, 300);
      return view;
    } finally { session.polling = false; }
  }

  async function save(id, replace, signal) {
    const session = requireSession(id);
    if (!session.approved || session.applying) throw new HttpError('RouterGo 授权尚未就绪或正在保存', 409);
    const { apiKey, token, view } = session.approved;
    session.applying = true;
    try {
      await syncInFlight?.promise.catch(() => {});
      const doc = writableDocument(), previous = profile(doc);
      if (!!previous !== session.hadProfile || previous?.apiKeyEnv !== session.previousRef
        || previous && normalizeRouterGoBaseURL(previous.baseURL) !== session.baseURL) {
        throw new HttpError('RouterGo 连接已变更，请重新登录', 409);
      }
      const oldRef = previous ? previous.apiKeyEnv || manualRef : undefined;
      const previousKey = await resolve(oldRef);
      if (previousKey && previousKey !== apiKey && replace !== true) {
        view.requireSwitch = true;
        throw new HttpError('当前 RouterGo 已有凭据。确认使用账号凭据后再保存', 409, 'switch_required');
      }
      const models = await discover(apiKey, signal, session.baseURL).catch(() => { throw new HttpError('暂时无法获取该账号的 RouterGo 模型，请重试', 502); });
      if (!models.length) throw new HttpError('该账号暂无可通过 API 调用的模型，请检查账号权限后重试', 422);
      requireSession(id);
      const sameKey = isRouterGoAccountReference(oldRef) && previousKey === apiKey;
      const keyRef = sameKey ? oldRef : 'BENCHGO_ROUTERGO_KEY_' + randomUUID().replaceAll('-', '');
      let changes;
      try {
        await modelState.lock(isRouterGoAccountReference(oldRef) ? oldRef : keyRef, async () => {
          const { prior, result } = await modelChanges(doc, models, oldRef);
          changes = result.changes;
          const changed = Object.values(changes).some(Boolean);
          const ops = previous ? [
            ...accountFieldOps(previous, session.baseURL),
            ...(sameKey ? [] : [set('apiKeyEnv', keyRef)]),
            ...(changed ? [set('models', result.next)] : []),
          ] : [{ op: 'set', path: providerPath, value: {
            baseURL: session.baseURL, displayName: session.name, api: routerGo.protocol, apiKeyEnv: keyRef, models: result.next,
          } }];
          requireSession(id);
          if (!sameKey) await ctx.credentials.set(keyRef, apiKey);
          await ctx.credentials.set(tokenRef(keyRef), token);
          await modelState.commit(keyRef, sameKey ? prior : { models: [], excluded: [] }, result, async () => {
            if (ops.length) await ctx.settings.mutate(namespace, ops, doc.revision);
          });
        });
      } catch {
        const latest = document();
        if (!sameKey && latest && profile(latest)?.apiKeyEnv !== keyRef) {
          await Promise.allSettled([ctx.credentials.unset(keyRef), ctx.credentials.unset(tokenRef(keyRef))]);
        }
        throw new HttpError('RouterGo 配置保存失败。请刷新模型设置后重试', 409);
      }
      clear();
      lastSync = { ref: keyRef, baseURL: session.baseURL, at: now(), result: { state: 'synced', ...changes } };
      return { state: 'connected', account: view.account, imported: changes.added };
    } finally {
      session.applying = false;
      if (current === session && session.expiresAt <= now()) clear();
    }
  }

  async function status(signal) {
    const previous = profile(document());
    if (!isRouterGoAccountReference(previous?.apiKeyEnv)) return { state: 'disconnected' };
    const [apiKey, token] = await Promise.all([resolve(previous.apiKeyEnv), resolve(tokenRef(previous.apiKeyEnv))]);
    if (!apiKey) return { state: 'disconnected' };
    if (!token) return { state: 'key-only' };
    const view = await account(token, apiKey, signal);
    if (profile(document())?.apiKeyEnv !== previous.apiKeyEnv) return { state: 'disconnected' };
    return { state: 'connected', ...view };
  }

  async function dispatch(input, signal) {
    switch (input.action) {
      case 'status': return status(signal);
      case 'start': {
        if (input.displayName !== undefined && typeof input.displayName !== 'string') throw new HttpError('RouterGo 显示名称无效');
        return start(input.displayName, input.baseURL, signal);
      }
      case 'poll': return poll(input.id, signal);
      case 'save': return save(input.id, input.replace, signal);
      case 'sync': return sync(input.force === true);
      case 'cancel': {
        const session = requireSession(input.id);
        if (session.applying) throw new HttpError('正在保存 RouterGo 配置', 409);
        clear();
        return { state: 'cancelled' };
      }
      default: throw new HttpError('未知 RouterGo 操作');
    }
  }

  return {
    clear,
    dispatch,
    sync,
    get pending() { return starting || !!current || !!syncInFlight; },
    dispose() { clear(); lifetime.abort(); },
  };
}

export function createRouterGoAccount(ctx, { fetcher = globalThis.fetch, discover = discoverRouterGoModels, now = Date.now, directory } = {}) {
  const connections = new Map();
  const modelState = createRouterGoModelState(directory);
  const capabilitySettings = createModelCapabilitySettings(directory);
  const connection = id => {
    if (!connections.has(id)) connections.set(id, createConnectionAccount(ctx, id, { fetcher, discover, now, modelState, capabilitySettings }));
    return connections.get(id);
  };
  const clear = () => { for (const service of connections.values()) service.clear(); };
  return {
    clear,
    async sync() {
      const doc = ctx.settings.describe().find(row => row.ns === namespace);
      const profiles = doc?.value?.providers ?? {};
      for (const [id, service] of connections) {
        if (!profiles[id] && !service.pending) { service.dispose(); connections.delete(id); }
      }
      for (const [id, profile] of Object.entries(profiles)) {
        if (isRouterGo(id) && isRouterGoAccountReference(profile.apiKeyEnv)) await connection(id).sync().catch(() => {});
      }
    },
    dispose() { for (const service of connections.values()) service.dispose(); connections.clear(); },
    async fetch(request) {
      try {
        assertSameOrigin(request, { allowDesktopOrigin: true });
        const input = await readJson(request, 2048);
        const id = input.providerId;
        if (!isRouterGo(id)) throw new HttpError('RouterGo 连接无效');
        return Response.json(await connection(id).dispatch(input, request.signal), { headers });
      } catch (error) {
        const known = error instanceof HttpError;
        return Response.json({ error: known ? error.message : 'RouterGo 操作失败，请重试', code: known ? error.code : undefined }, {
          status: known ? error.status : 500, headers,
        });
      }
    },
  };
}

export function mountRouterGoAccount(ctx, { directory } = {}) {
  const service = createRouterGoAccount(ctx, { directory });
  ctx.effect(() => ctx.connection.fetch.register({ path: routerGoAccountPath, methods: ['POST'], requestBody: 'buffered', fetch: service.fetch }));
  ctx.effect(() => {
    const refresh = () => { void service.sync().catch(() => {}); };
    const timer = setInterval(refresh, syncInterval);
    timer.unref?.();
    refresh();
    return () => { clearInterval(timer); service.dispose(); };
  });
}
