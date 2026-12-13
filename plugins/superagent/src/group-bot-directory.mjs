import { defaultBot } from './bots.mjs';
import { DEFAULT_BOT_NAME } from '../shared/bot-name.mjs';

const botError = (message, code, status) => Object.assign(new Error(message), { code, status });
const connectionReads = new Set(['connections', 'connectionCatalog', 'connectionStatus']);
const connectionWrites = new Set(['connectionConfigure', 'connectionVerify', 'connectionCredential', 'connectionAction']);
export const isGroupBotConnectionAction = action => connectionReads.has(action) || connectionWrites.has(action);
const communicationOps = new Set(['communications', 'openChannel', 'channelHistory', 'channelSend']);
const modelOps = new Set(['modelCatalog', 'setModel']);
const sideOps = new Set(['sideThreads', 'createSide', 'openSide', 'archiveSide']);

export async function groupBotConnection({ store, dispatch }, query, origin) {
  const input = query.connection;
  if (!origin?.hostId || !origin.groupId || !isGroupBotConnectionAction(input?.action) || input.channel === 'api')
    throw botError('此操作需要设备组 BOT 渠道授权', 'GROUP_BOT_CHANNEL_DENIED', 403);
  const bot = (await store.getState()).bots.find(row => row.id === query.botId);
  if (!bot) throw botError('所属设备上找不到此 BOT', 'BOT_NOT_FOUND', 404);
  const result = await dispatch({ ...input, botId: bot.id, threadId: bot.threadId }, { principal: { kind: 'owner' } });
  return input.action === 'connectionCatalog' ? { channels: result.channels.filter(channel => channel.id !== 'api') } : result;
}

export async function groupBotOperation(engine, { op = 'list', botId, pinned, threadId, sessionId, before, text, requestId, model, revision, document, archived } = {}, origin) {
  if (op === 'list') return engine.listBots();
  if (!['open', 'pin', 'history', 'send', 'document'].includes(op) && !communicationOps.has(op) && !modelOps.has(op) && !sideOps.has(op))
    throw botError('未知 BOT 操作', 'INVALID_BOT_OPERATION', 422);
  const bot = (await engine.listBots()).find(row => row.id === botId);
  if (!bot) throw botError('所属设备上找不到此 BOT', 'BOT_NOT_FOUND', 404);
  if (op === 'pin') return engine.pinBot(bot.id, pinned);
  if (op === 'modelCatalog') return { botId, ...await engine.botModelCatalog() };
  if (op === 'setModel') return engine.setBotModel(bot.id, model, revision);
  if (op === 'document') return engine.botDocument(bot, document, origin);
  if (op === 'open') {
    const session = await engine.ensureSession({ threadId: bot.threadId });
    return { botId: bot.id, threadId: bot.threadId, sessionId: String(session.id) };
  }
  if (op === 'sideThreads') return { botId, bot: { name: bot.name, pet: bot.pet }, threads: await engine.sideThreads(bot) };
  if (op === 'createSide') {
    const created = await engine.createThread(bot.threadId);
    return { botId, threadId: created.id, sessionId: created.sessionId, title: created.title };
  }
  let target = bot.threadId;
  if (sideOps.has(op) || (['history', 'send'].includes(op) && threadId !== undefined && threadId !== bot.threadId)) {
    const side = (await engine.sideThreads(bot)).find(row => row.id === threadId);
    if (!side || side.archived && op !== 'archiveSide') throw botError('此 BOT 的旁聊不存在或已归档', 'BOT_SESSION_CHANGED', 404);
    target = side.id;
    if (op === 'archiveSide') {
      if (typeof archived !== 'boolean') throw botError('无效归档状态', 'INVALID_BOT_OPERATION', 422);
      await engine.archiveThread(target, archived);
      return { botId, threadId: target, archived };
    }
    if (op === 'openSide') {
      const session = await engine.ensureSession({ threadId: target });
      return { botId, threadId: target, sessionId: String(session.id), title: side.title };
    }
  }
  if (communicationOps.has(op)) {
    const threads = await engine.channelThreads(bot.id);
    if (op === 'communications') return { botId, threads };
    const channel = threads.find(row => row.id === threadId && row.integrationArchived !== true);
    if (!channel) throw botError('BOT 通讯会话不存在或已归档', 'BOT_SESSION_CHANGED', 404);
    target = channel.id;
    if (op === 'openChannel') return { botId, threadId: target, sessionId: channel.sessionId };
    if (sessionId !== channel.sessionId) throw botError('BOT 通讯会话已变化，请重新打开', 'BOT_SESSION_CHANGED', 409);
  }
  if (typeof sessionId !== 'string' || !sessionId) throw botError('缺少 BOT 原会话标识', 'INVALID_BOT_SESSION', 422);
  if (op === 'send' || op === 'channelSend') {
    if (typeof text !== 'string' || text.trim() === '/clear' || typeof requestId !== 'string' || !requestId)
      throw botError('请提供有效的 BOT 消息与请求标识', 'INVALID_BOT_MESSAGE', 422);
    await engine.send({ threadId: target, text, requestId, expectedSessionId: sessionId });
    return { botId: bot.id, threadId: target, sessionId, requestId };
  }
  const history = await engine.history(target, { before });
  if (history.sessionId !== sessionId) throw botError('BOT 的会话已变化，请重新打开', 'BOT_SESSION_CHANGED', 409);
  const messages = history.messages.flatMap(({ seq, role, text, direction }) => typeof text === 'string' && text ? [{ seq, role, text, ...(direction && { direction }) }] : []);
  return { botId: bot.id, threadId: target, sessionId, messages, hasMore: history.hasMore, nextBefore: history.nextBefore,
    running: history.running || history.requests.some(row => ['queued', 'processing'].includes(row.status)), error: history.error };
}

export function createGroupBotDirectory({ engine, link }) {
  const cache = new Map();
  let readVersion = 0;
  const cacheKey = (scope, host) => JSON.stringify([scope.groupId, host.id, host.generation]);
  const scopedBot = (bot, scope, host) => ({ ...bot, hostId: host.id, hostName: host.name,
    hostGeneration: host.generation, local: host.id === scope.localId, online: host.online, observedAt: host.observedAt });

  async function list(signal) {
    const scope = link()?.botScope?.();
    if (!scope) { cache.clear(); return { bots: await engine.listBots(), hosts: [] }; }
    const members = scope.devices.filter(row => row.id === scope.localId || row.read);
    const keys = new Set(members.map(host => cacheKey(scope, host)));
    for (const key of cache.keys()) if (!keys.has(key)) cache.delete(key);
    const version = ++readVersion;
    const results = await Promise.all(members.map(async host => {
      const key = cacheKey(scope, host), local = host.id === scope.localId;
      const info = { id: host.id, name: host.name, generation: host.generation, local };
      try {
        const bots = local ? await engine.listBots() : await host.read({ op: 'list' }, signal);
        signal?.throwIfAborted();
        scope.assertCurrent();
        if (!Array.isArray(bots) || bots.some(bot => typeof bot?.id !== 'string' || typeof bot.threadId !== 'string' || typeof bot.name !== 'string'))
          throw botError('设备返回的 BOT 目录无效', 'INVALID_BOT_DIRECTORY', 502);
        const observedAt = new Date().toISOString();
        if (!local && (cache.get(key)?.version ?? 0) < version) cache.set(key, { bots, observedAt, version });
        return { ...info, online: true, observedAt, bots };
      } catch (error) {
        signal?.throwIfAborted();
        scope.assertCurrent();
        if (local) throw error;
        const cached = cache.get(key);
        const bots = cached?.bots ?? (host.id === scope.authorityId ? [{ ...defaultBot, name: DEFAULT_BOT_NAME }] : []);
        return { ...info, online: false, observedAt: cached?.observedAt, bots,
          error: { code: error.code, message: error.message } };
      }
    }));
    scope.assertCurrent();
    const defaultHost = scope.authorityId ?? scope.localId;
    const bots = results.flatMap(host => host.bots.filter(bot => bot.id !== defaultBot.id || host.id === defaultHost)
      .map(bot => scopedBot(bot, scope, host))).sort((a, b) => Number(b.pinned) - Number(a.pinned));
    return { bots, hosts: results.map(({ bots, ...host }) => host) };
  }

  async function operate({ op, botId, hostId, hostGeneration, pinned, sessionId, before, text, requestId, threadId, connection, model, revision, document, archived }, signal) {
    const scope = link()?.botScope?.();
    if (!scope && hostId !== undefined) throw botError('设备组已变更，请刷新 BOT 目录', 'GROUP_CHANGED', 409);
    const host = scope?.devices.find(row => row.id === (hostId ?? scope.localId));
    if (scope && (!host || hostGeneration !== undefined && hostGeneration !== host.generation))
      throw botError('BOT 的所属设备已变更，请刷新目录', 'BOT_HOST_UNAVAILABLE', 404);
    const local = !scope || host.id === scope.localId;
    if (!local && !host.call) throw botError('BOT 的所属设备不可用', 'BOT_HOST_UNAVAILABLE', 404);
    const scopedSession = ['history', 'send', 'channelHistory', 'channelSend'].includes(op);
    const remoteChannel = communicationOps.has(op) || op === 'connection';
    if (!local && (modelOps.has(op) || op === 'document' || sideOps.has(op)) && (typeof hostGeneration !== 'string' || !hostGeneration))
      throw botError('请刷新 BOT 的所属设备后重试', 'BOT_HOST_UNAVAILABLE', 409);
    if (remoteChannel && (local || typeof hostGeneration !== 'string' || !hostGeneration))
      throw botError('请从所属设备目录重新打开 BOT 通讯', 'INVALID_BOT_SESSION', 403);
    if (scopedSession && (local || typeof hostGeneration !== 'string' || typeof sessionId !== 'string' || !sessionId))
      throw botError('请从所属设备目录重新打开 BOT 对话', 'INVALID_BOT_SESSION', 403);
    const query = { op, botId, pinned, sessionId, before, text, requestId, threadId, connection, model, revision, document, archived };
    const read = ['history', 'communications', 'openChannel', 'channelHistory', 'modelCatalog', 'sideThreads'].includes(op)
      || op === 'connection' && connectionReads.has(connection?.action) || op === 'document' && document?.op === 'read';
    const result = local ? await groupBotOperation(engine, query)
      : await (read ? host.read : host.call)(query, signal);
    signal?.throwIfAborted();
    scope?.assertCurrent();
    if (!scope) return result;
    if (op === 'document') {
      if (result?.botId !== botId || result.document?.name !== document?.name || typeof result.document.hash !== 'string')
        throw botError('所属设备返回的 BOT 档案不匹配', 'INVALID_BOT_DOCUMENT', 502);
      return result;
    }
    if (modelOps.has(op)) {
      if (result?.botId !== botId || (op === 'modelCatalog'
        ? !Array.isArray(result.providers) || !Array.isArray(result.models)
        : result.revision !== revision + 1 || (model === null ? result.model !== null
          : model?.providerId !== result.model?.providerId || model?.modelId !== result.model?.modelId))) {
        throw botError('所属设备返回的 BOT 模型设置无效', 'INVALID_BOT_MODEL', 502);
      }
      if (op === 'setModel') {
        const version = ++readVersion, key = cacheKey(scope, host), cached = cache.get(key);
        if (cached) cache.set(key, { ...cached, version, bots: cached.bots.map(bot => bot.id === botId
          && (bot.modelPreference?.revision ?? 0) < result.revision
          ? { ...bot, modelPreference: { model: result.model, revision: result.revision } } : bot) });
      }
      return result;
    }
    if (op === 'connection') return result;
    if (op === 'communications' && result?.botId === botId && Array.isArray(result.threads)) return result;
    if (op === 'sideThreads' || op === 'archiveSide') {
      if (result?.botId !== botId || (op === 'sideThreads' ? !Array.isArray(result.threads)
        : result.threadId !== threadId || result.archived !== archived))
        throw botError('响应的 BOT 旁聊身份不一致', 'INVALID_BOT_SESSION', 502);
      return result;
    }
    if (op === 'pin') {
      if (result?.id !== botId) throw botError('响应的 BOT 身份不一致', 'INVALID_BOT_DIRECTORY', 502);
      const observedAt = new Date().toISOString(), key = cacheKey(scope, host), cached = cache.get(key);
      if (cached?.bots.some(bot => bot.id === botId)) cache.set(key, { ...cached, observedAt, version: ++readVersion,
        bots: cached.bots.map(bot => bot.id === botId ? result : bot) });
      return scopedBot(result, scope, { ...host, online: true, observedAt });
    }
    if (result?.botId !== botId || typeof result.sessionId !== 'string')
      throw botError('响应的 BOT 会话身份不一致', 'INVALID_BOT_SESSION', 502);
    if (threadId !== undefined && (remoteChannel || scopedSession || op === 'openSide') && result.threadId !== threadId)
      throw botError('响应的 BOT 会话身份不一致', 'INVALID_BOT_SESSION', 502);
    if (op === 'openChannel' || op === 'openSide' || op === 'createSide') return result;
    if (scopedSession) {
      if (result.sessionId !== sessionId || (['send', 'channelSend'].includes(op) ? result.requestId !== requestId : !Array.isArray(result.messages)))
        throw botError('响应的 BOT 会话身份不一致', 'INVALID_BOT_SESSION', 502);
      return result;
    }
    return { ...result, hostId: host.id, local };
  }

  async function create(input) {
    const bot = await engine.createBot(input);
    const scope = link()?.botScope?.();
    const host = scope?.devices.find(row => row.id === scope.localId);
    return host ? scopedBot(bot, scope, { ...host, online: true, observedAt: new Date().toISOString() }) : bot;
  }

  return { list, create, operate };
}
