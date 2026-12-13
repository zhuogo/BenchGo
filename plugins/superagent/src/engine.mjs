import { inspectRouterRecovery, routerRecoveryRequests, routerRecoverySource } from './router-recovery.mjs';
import { createAuxiliaryCompactionHook } from './auxiliary-compaction.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store';
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol';
import { validateAssistantModels } from './store.mjs';
import { botRouterModels } from './routing.mjs';
import { recordDesktopTrigger } from './desktop-trigger.mjs';
import { createMessageInbox, interruptedResultClaim } from './message-inbox.mjs';
import { activeChatReply, chatPublicationType, projectChatMessages, chatNotificationIdentities } from './chat-publication.mjs';
import { historyPage, updateHistoryIndex } from './history-index.mjs';
import { modelFallbackType, modelFallbackSource, modelRouteType, readModelFallbacks } from './model-fallback.mjs';
import { findExecutionSessionOwner } from './execution-session.mjs';
import { isChatUserMessage } from './question-reply.mjs';
import { hostReplyPublicationOf, isHostReplyRequest } from '../../base/shared/public-chat-record.mjs';
import { reconcileRoutedReasoning } from '../../base/shared/live-reasoning.mjs';
import { approvalSignalBinding } from './approval-chat-binding.mjs';
import { channelMessageRecordType } from './channel-session-record.mjs';
import { createSessionRoleAssembly, liveSessionRole } from './session-role-assembly.mjs';
import { atSessionBoundary, mountRouterSession, routerWriterClosing, waitRouterWriterRelease } from './router-session-attachment.mjs';
import { createTaskExpression } from './router-task-expression.mjs';
import { createRouterSessionSetup, routeKey } from './router-session-setup.mjs';
import { botWelcome, defaultBot, isBotConsultation } from './bots.mjs';
import { DEFAULT_BOT_NAME } from '../shared/bot-name.mjs';
import { botResourceDocument } from './profile-documents.mjs';
import { createGroupBotDirectory, groupBotOperation } from './group-bot-directory.mjs';
import { channelSessionKey } from './channel-policy.mjs';
import { createGroupBotConsultations } from './group-bot-consultations.mjs';
import { currentTaskReplySignal } from './task-reply.mjs';
import { recoveryStorage } from './execution-evidence.mjs';

const copy = value => structuredClone(value);
export async function readBuiltinLayer(source = new URL('../prompts/builtin-layer.md', import.meta.url)) {
  let document;
  try { document = await readFile(source, 'utf8'); }
  catch (cause) { throw Object.assign(new Error('BenchGo 内置层提示词无法读取，请检查插件文件后重启服务', { cause }), { code: 'BUILTIN_LAYER_UNAVAILABLE' }); }
  const heading = /^# 内置层\s*$/mu.exec(document);
  const body = heading ? document.slice(heading.index).trim() : '';
  if (!body || !body.slice('# 内置层'.length).trim()) throw Object.assign(new Error('BenchGo 内置层提示词正文缺失，请修复插件文件后重启服务'), { code: 'BUILTIN_LAYER_INVALID' });
  return body;
}

/** Assistant-owned Harness sessions; the engine remains the sole transcript writer. */
export async function createAssistantEngine({ ctx, store, setupTools, scheduleBridge, compactionPlugin, appendChatRecord, onClearMain, onSourceMessage, onTaskReply, resumeExecutionSession, readWatchdogFacts, now = Date.now, cooldownMs = 30_000 }) {
  const builtinLayer = await readBuiltinLayer();
  const Compaction = compactionPlugin ?? (await import('@deepseek-ai/dsh-compaction-basic')).default;
  const handles = new Map(), pending = new Map(), listeners = new Set(), cooldowns = new Map(), models = new Map(), errors = new Map(), failures = new Map(), sending = new Map();
  const appendRecord = appendChatRecord ?? appendPluginRecord;
  const nativeSubmissions = new Map();
  const archivingThreads = new Set();
  const resettingThreads = new Map();
  const lifecycle = new AbortController();
  const link = () => ctx.get?.('benchgoLink');
  const botPreferences = new Map();
  let routerConfig;
  function rememberBotModel(botId, preference) {
    if (preference && (botPreferences.get(botId)?.revision ?? 0) < preference.revision) botPreferences.set(botId, preference);
  }
  async function refreshRouterConfig() {
    const config = await store.getConfig();
    validateAssistantModels(config.models);
    if (!routerConfig || !Number.isSafeInteger(config.revision) || config.revision >= routerConfig.revision) routerConfig = config;
    return config;
  }
  const stopRouterConfig = store.subscribeConfig?.(() => {
    void refreshRouterConfig().catch(error => ctx.logger?.warn?.(`Router model settings: ${error.message}`));
  });
  const localBots = {
    listBots: () => store.bots.list(), pinBot: (botId, pinned) => store.bots.pin(botId, pinned), ensureSession, createBot,
    send: request => api.send(request),
    history: (...args) => api.history(...args),
    createThread: parentThreadId => api.createThread({ parentThreadId, title: '新旁聊' }),
    archiveThread: (threadId, archived) => api.updateThread(threadId, { archived }),
    async sideThreads(bot) {
      const { threads, requests } = await store.getState();
      const queued = new Set((requests || []).filter(row => row.status === 'queued').map(row => row.threadId));
      const pendingInput = ctx.get?.('typertGateway')?.getPendingRemoteEvents?.() ?? [];
      const waiting = new Set(pendingInput.filter(row => ['approval/request', 'user-questions/request'].includes(row.event)).map(row => String(row.agentId)));
      return threads.filter(row => row.id !== bot.threadId && (row.botId ?? defaultBot.id) === bot.id
        && !row.sourceKey && (!row.source?.channel || row.source.channel === 'desktop'))
        .map(({ id, title, sessionId, archived, pinned, createdAt }) => {
          const agent = handles.get(id)?.agent ?? (sessionId && ctx.agents.get(sessionId));
          const status = waiting.has(sessionId) ? 'waiting' : agent?.status === 'running' ? 'running' : queued.has(id) ? 'queued' : undefined;
          return { id, title, sessionId, archived, pinned, createdAt, status: archived ? undefined : status };
        });
    },
    botDocument: (bot, input, origin) => botResourceDocument(store, bot, input, origin),
    async channelThreads(botId) {
      const { threads } = await store.getState();
      return threads.filter(row => (row.botId || defaultBot.id) === botId && !row.archived && row.sessionId
        && typeof row.source?.channel === 'string' && !['api', 'desktop'].includes(row.source.channel)
        && ['direct', 'group', 'topic'].includes(row.source.sourceType) && row.sourceKey === channelSessionKey(row.source))
        .map(({ id, sessionId, sourceKey, source, createdAt }) => {
          const { channel, sourceType, accountId, appId, connectionId, conversationId, conversationName, senderName, topicId } = source;
          return { id, sessionId, botId, sourceKey, createdAt, source: { channel, sourceType, accountId, appId, connectionId, conversationId, conversationName, senderName, topicId } };
        });
    },
    async setBotModel(botId, model, revision) {
      assertOpen();
      const saved = await store.bots.setModel(botId, model, revision, async ({ providerId, modelId }) => {
        if (!ctx.llm.listProviders().some(provider => provider.id === providerId)
          || !(await ctx.llm.listModels(providerId)).some(row => row.id === modelId)) {
          throw Object.assign(new Error('所属设备的模型目录中找不到此供应商和模型'), { code: 'BOT_MODEL_UNAVAILABLE', status: 422 });
        }
      });
      rememberBotModel(botId, { model: saved.model, revision: saved.revision });
      return saved;
    },
    async botModelCatalog() {
      const providers = await catalog({ includeReasoning: false });
      return {
        providers: providers.map(({ id, name, available }) => ({ id, name, available })),
        models: providers.flatMap(provider => provider.models.map(({ id, name }) => ({ id, name, provider: provider.id }))),
      };
    },
  };
  const groupBots = createGroupBotDirectory({ engine: localBots, link });
  const agentCompaction = new Map();
  const routeCompaction = createAuxiliaryCompactionHook({ getConfig: () => store.getConfig(), dispatch: options => ctx.llm.stream(options),
    onRoute: routing => {
      const id = `auxiliary:${randomUUID()}`;
      store.ledger.append({ id, sourceKey: id, kind: 'auxiliary-request', content: '辅助压缩模型路由', metadata: routing });
    },
  });
  const stopAuxiliary = ctx.on('llm/stream', (options, next) => {
    if (options.purpose !== 'compaction' || ![...handles.values()].some(handle => handle.agent.id === options.sessionId)) return next();
    return routeCompaction(options, next);
  });
  let stopped = false, stateQueue = Promise.resolve(), threadCreationQueue = Promise.resolve(), disposal, recoveringMain;
  const assertOpen = () => { if (stopped) throw new Error('总助手已关闭'); };
  const emit = event => { for (const listener of listeners) { try { listener(copy(event)); } catch { /* Observers cannot interrupt the engine. */ } } };
  const historyCache = new Map();
  const timings = new Map(), received = new Map();
  const receive = requestId => {
    if (!requestId) return;
    if (!received.has(requestId)) received.set(requestId, now());
    if (received.size > 512) received.delete(received.keys().next().value);
  };
  const mark = (sessionId, stage, metadata = {}) => {
    const value = timings.get(sessionId);
    if (!value) return;
    const at = now();
    value.marks[stage] ??= at;
    const step = value.steps.at(-1);
    if (step) step.marks[stage] ??= at;
    Object.assign(value, metadata);
  };
  const stopHistory = ctx.on('session/event', (session, event) => {
    const cached = historyCache.get(session.id);
    if (cached) {
      if (cached.events) {
        if (event.seq === cached.events.length) cached.events.push(event);
        else if (event.seq >= cached.events.length) { historyCache.delete(session.id); }
      } else cached.pending.push(event);
    }
    const owner = [...handles.entries()].find(([, handle]) => handle.agent.id === session.id);
    if (!owner) return;
    if ([chatPublicationType, channelMessageRecordType, 'turn/end'].includes(event.type)) {
      try {
        for (const identity of chatNotificationIdentities(session.snapshotEvents(), event)) store.orchestration.recordChatPublication({
          sessionId: session.id, sourceSeq: event.seq, threadId: owner[0], ...identity,
        });
      } catch (error) { ctx.logger?.warn?.(`SuperAgent reply notification: ${error.code || error.name}`); }
    }
    if (event.type === 'turn/start') timings.set(session.id, { turn: event.data.turn, marks: { turnStarted: now() }, steps: [], tools: [] });
    if (event.type === 'user/message' && isChatUserMessage(event.data)) {
      mark(session.id, 'admitted', { requestId: event.data.id });
      const requestId = event.data.source?.rpcId ?? event.data.source?.requestId;
      const value = timings.get(session.id);
      if (value && received.has(requestId)) value.marks.received = received.get(requestId);
      received.delete(requestId);
    }
    if (event.type === 'request/header') mark(session.id, 'requestPrepared');
    if (event.type === chatPublicationType) mark(session.id, 'published');
    if (event.type === 'turn/end') {
      mark(session.id, 'settled', { outcome: event.data.reason?.kind });
      const value = timings.get(session.id);
      if (value) {
        const measurement = { sessionId: session.id, ...value };
        emit({ type: 'timing', ...measurement });
        try { store.ledger.append({ id: `router-timing:${session.id}:${event.seq}`, sourceKey: `router-timing:${session.id}:${event.seq}`,
          kind: 'router-timing', content: 'Router turn timing', metadata: measurement }); } catch { /* Timing cannot fail delivery. */ }
        timings.delete(session.id);
      }
    }
  });
  const stopTiming = ctx.on('llm/stream', (options, next) => {
    if (!timings.has(options.sessionId) || options.purpose === 'compaction') return next();
    mark(options.sessionId, 'providerDispatched');
    return (async function* () {
      try {
        for await (const chunk of next()) {
          mark(options.sessionId, 'providerFirstChunk');
          if (chunk.type === 'text-delta' && chunk.text) mark(options.sessionId, 'firstText');
          yield chunk;
        }
      } finally { mark(options.sessionId, 'providerSettled'); }
    })();
  });
  async function historySnapshot(sessionId) {
    let cached = historyCache.get(sessionId);
    if (!cached) {
      cached = { pending: [] };
      historyCache.set(sessionId, cached);
      if (historyCache.size > 8) historyCache.delete(historyCache.keys().next().value);
      cached.loading = ctx.sessionQuery.readSession(sessionId).then(snapshot => {
        cached.events = [...snapshot.events];
        for (const event of cached.pending) if (event.seq >= cached.events.length) cached.events.push(event);
        delete cached.pending;
        return cached;
      }).catch(error => { if (historyCache.get(sessionId) === cached) historyCache.delete(sessionId); throw error; });
    }
    await cached.loading;
    if (cached.watermark !== cached.events.length) {
      // Ordinary turns are self-contained. Keep the completed prefix and replay
      // only the active tail; question/fallback/internal references use full folding.
      let start = cached.events.findLastIndex(event => event.type === 'turn/start' && event.seq < (cached.watermark ?? 0));
      const tail = start < 0 ? cached.events : cached.events.slice(start);
      const independent = cached.messages && start >= 0 && tail.every(event =>
        !(event.type === 'user/message' && !['user', 'runtime-context'].includes(event.data?.source?.kind))
        && !(event.type === 'tool/call' && event.data?.name === 'ask_user_question')
        && (!event.type.startsWith('plugin:') || [chatPublicationType, modelRouteType].includes(event.type)));
      const approvalRequests = new Map(((await store.getState()).requests || [])
        .filter(row => row.sessionId === sessionId && row.messageId && row.taskReply?.kind === 'approval')
        .map(row => [row.messageId, approvalSignalBinding(row.taskReply, row.threadId)]));
      const projection = { approvalForRequest: (requestId, eventKey) => {
        const binding = approvalRequests.get(requestId);
        return binding?.eventKey === eventKey ? binding : null;
      } };
      cached.messages = independent
        ? [...cached.messages.filter(row => row.seq < cached.events[start].seq), ...projectChatMessages(tail, projection)]
        : projectChatMessages(cached.events, projection);
      cached.index = updateHistoryIndex(cached.events, cached.index);
      delete cached.activeReply;
      cached.watermark = cached.events.length;
    }
    return cached;
  }
  function updateState(change) {
    const operation = stateQueue.catch(() => {}).then(async () => {
      for (let attempt = 0; attempt < 8; attempt++) {
        const state = await store.getState();
        try { return await store.updateState(change(state), { revision: state.revision }); }
        catch (error) { if (error.code !== 'REVISION_CONFLICT' || attempt === 7) throw error; }
      }
    });
    stateQueue = operation;
    return operation;
  }
  function threadFromState(state, threadId) {
    if (threadId === 'main') return { id: 'main', botId: defaultBot.id, sessionId: state.mainSessionId, title: DEFAULT_BOT_NAME };
    return state.threads.find(item => item.id === threadId);
  }
  async function thread(threadId) {
    const value = threadFromState(await store.getState(), threadId);
    if (!value) throw new Error('旁聊不存在');
    return value;
  }
  const ownerSessionIds = (state, record) => [...new Set([...(state.sessionLineage?.[record.id] || []), record.sessionId].filter(Boolean))];
  async function taskOwnerScope(threadId = 'main') {
    const record = await thread(threadId);
    const state = await store.getState();
    return { threadId, sessionIds: ownerSessionIds(state, record) };
  }
  function replaySessionIds(state, threadId, sourceSessionId) {
    const record = threadFromState(state, threadId);
    if (!record || record.archived || record.sourceKey || record.sessionId !== sourceSessionId
      || resettingThreads.has(threadId) || archivingThreads.has(threadId)) return null;
    return ownerSessionIds(state, record);
  }
  function canRecoverResultClaim(state, row, sessionId) {
    if (row.taskReply?.kind !== 'result' || row.suppressed || row.replyNotified) return false;
    if (row.batchMessageId && row.batchMessageId !== row.messageId) return false;
    const source = row.taskReply.source;
    if (source?.channel !== 'desktop' || (source.threadId || 'main') !== row.threadId
      || !replaySessionIds(state, row.threadId, sessionId)?.includes(source.sessionId)) return false;
    const signal = currentTaskReplySignal(store.orchestration, row.taskReply);
    if (!signal) return false;
    const result = store.orchestration.results(signal.taskId).find(item => item.version === signal.resultVersion);
    return Boolean(result && !result.reply && (!result.notification?.messageId || result.notification.messageId === row.messageId));
  }
  async function recoverInterruptedResultClaims() {
    const state = await store.getState();
    const storage = recoveryStorage(ctx);
    if (!storage?.open) return;
    for (const row of state.requests || []) {
      const sessionId = row.sessionId;
      const cold = () => !ctx.agents.get(sessionId) && !ctx.sessions.get(sessionId);
      if (!sessionId || !['processing', 'uncertain'].includes(row.status) || !canRecoverResultClaim(state, row, sessionId) || !cold()) continue;
      const signal = AbortSignal.timeout(5000);
      let writer;
      try {
        writer = await storage.open(sessionId, 'write', { signal });
        if (writer.id !== sessionId || writer.access !== 'write' || !cold()) continue;
        const { events } = await writer.read(undefined, undefined, { signal });
        const turn = interruptedResultClaim(row, events);
        if (turn === undefined || row.recoveredClaim?.turn === turn) continue;
        await updateState(current => {
          const receipt = current.requests?.find(item => item.requestId === row.requestId);
          if (!receipt || receipt.status !== row.status || receipt.messageId !== row.messageId || receipt.sessionId !== sessionId
            || receipt.recoveredClaim?.turn === turn || !cold() || !canRecoverResultClaim(current, receipt, sessionId)) return {};
          return { requests: current.requests.map(item => item === receipt || receipt.batchMessageId && item.batchMessageId === receipt.batchMessageId
            ? { ...item, status: 'queued', error: undefined, recoveredClaim: { sessionId, turn }, updatedAt: new Date(now()).toISOString() } : item) };
        });
      } catch (error) {
        ctx.logger?.debug?.(`SuperAgent result claim recovery: ${error.code || error.name}`);
      } finally {
        try { await writer?.close(); }
        catch (error) { ctx.logger?.debug?.(`SuperAgent result claim writer release: ${error.code || error.name}`); }
      }
    }
  }
  const { mayPublishTaskReply, settleTaskReply, disposeTaskReplies, ...expressionApi } = createTaskExpression({ ctx, store, now, thread, taskOwnerScope, replaySessionIds, updateState, ensureSourceThread, readWatchdogFacts, onTaskReply, assertOpen, isStopped: () => stopped,
    get inbox() { return inbox; } });
  const sessionRuntime = { ctx, store, now, cooldownMs, builtinLayer, Compaction, appendRecord, appendChatRecord, setupTools, scheduleBridge, onSourceMessage, emit, mark,
    timings, thread, routerModels,
    // Native calls have a durable route. For direct host followups the claim
    // handler runs synchronously before Harness captures the model for the step.
    currentRouterModels: botId => routerConfig && botRouterModels({ modelPreference: botPreferences.get(botId ?? defaultBot.id) }, routerConfig),
    taskOwnerScope, mayPublishTaskReply, isStopped: () => stopped, cooldowns, errors, failures, models,
    agentCompaction,
    get inbox() { return inbox; } };
  async function routerModels(threadId) {
    const [config, bot] = await Promise.all([refreshRouterConfig(), store.bots?.forThread(threadId)]);
    if (bot) rememberBotModel(bot.id, bot.modelPreference);
    return botRouterModels(bot, config);
  }
  async function prepareRouterMessage(threadId, agent, message, { recovery = false } = {}) {
    let candidates = await routerModels(threadId);
    if (recovery) {
      const current = agent.model.current();
      if (!current) throw new Error('Router 恢复缺少已记录的模型选择');
      const maxTokens = agent.session.requestHeader()?.config.maxTokens;
      const saved = { providerId: current.provider, modelId: current.model, options: {
        ...(current.reasoningEffort === undefined ? {} : { reasoningEffort: current.reasoningEffort }),
        ...(maxTokens === undefined ? {} : { maxTokens }),
      } };
      candidates = [saved, ...candidates.filter(model => routeKey(model) !== routeKey(saved))];
    }
    const primary = candidates[0];
    if (!primary) throw Object.assign(new Error('请先在协作模型中配置 Router 或 BOT 模型'), { code: 'ASSISTANT_MODELS_UNAVAILABLE' });
    // The official loop captures its route before pre-step, so selection must
    // finish before this message enters followup. The queue belongs to that message.
    candidates = await reconcileRoutedReasoning(ctx.llm, candidates);
    appendRecord(agent.session, modelRouteType, { messageId: message.id, models: candidates });
  }
  const inbox = createMessageInbox({
    getState: () => store.getState(), updateState, ensureSession,
    getAgent: threadId => {
      if (threadId !== 'main' && resettingThreads.has(threadId)) return undefined;
      const handle = handles.get(threadId);
      return handle && ctx.agents.get(handle.agent.id) === handle.agent && (!handle.current || handle.current()) ? handle.agent : undefined;
    },
    readSession: sessionId => ctx.sessionQuery.readSession(sessionId),
    currentResult: signal => currentTaskReplySignal(store.orchestration, signal),
    beforeDispatch: async (request, agent) => {
      await liveSessionRole(agent)?.reconcile();
      if (request.recoveredClaim && (request.recoveredClaim.sessionId !== agent.id
        || !canRecoverResultClaim(await store.getState(), request, agent.id)
        || interruptedResultClaim(request, agent.session.snapshotEvents()) !== request.recoveredClaim.turn)) return false;
      if (request.taskReply && !await mayPublishTaskReply(request.threadId, request.message)) return false;
      if ((await thread(request.threadId)).sourceKey && !request.taskReply) return;
      await prepareRouterMessage(request.threadId, agent, request.message);
      if (!request.botConsultation && !(await thread(request.threadId)).sourceKey) recordDesktopTrigger(store.orchestration, { sessionId: agent.id, threadId: request.threadId, message: request.message });
    },
    onDispatch: request => { errors.delete(request.threadId); failures.delete(request.threadId); },
    onSettled: row => row.botConsultation ? deliverBotConsultation(row) : settleTaskReply(row),
    onChange: emit, now, isStopped: () => stopped,
  });
  const groupConsultations = createGroupBotConsultations({ scope: () => { const service = link(); return service && (service.botScope?.() ?? null); },
    getState: () => store.getState(), updateState,
    listBots: localBots.listBots, enqueueIncoming: inbox.enqueueBotConsultation, publish: publishBotConsultation,
    isOriginCurrent: async consultation => Boolean(await consultationOrigin(consultation)), signal: lifecycle.signal, now });
  async function consultationOrigin(consultation) {
    const origin = threadFromState(await store.getState(), consultation.originThreadId);
    if (origin?.sessionId === consultation.originSessionId && !origin.archived) return origin;
  }
  async function botConsultationResult(row) {
    if (row.status === 'processed') {
      const { events } = await ctx.sessionQuery.readSession(row.sessionId);
      const fallback = [...readModelFallbacks(events).values()].findLast(plan => plan.requestId === row.messageId && !plan.cancelled);
      const start = events.findIndex(event => event.type === 'user/message' && event.data?.id === (fallback?.message.id ?? row.messageId));
      const end = events.findIndex((event, index) => index > start && event.type === 'turn/end');
      if (start >= 0 && end > start && events[end].data?.reason?.kind === 'completed') {
        const answer = events.slice(start + 1, end).findLast(event => event.type === 'assistant/message' && !event.data.interrupted
          && !event.data.parentCallId && event.data.message?.source?.kind === 'model');
        const text = answer?.data.message.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
        if (text?.trim()) return { text };
      }
    }
    return row.error ? { error: row.error } : {};
  }
  async function publishBotConsultation(consultation, { text, error }) {
    if (stopped) return;
    const origin = await consultationOrigin(consultation);
    if (!origin) return;
    const agent = await ensureSession({ threadId: origin.id });
    if (agent.id !== origin.sessionId) return;
    const requestId = consultation.id;
    if (!agent.session.snapshotEvents().some(event => event.type === chatPublicationType && event.data?.requestId === requestId)) {
      const author = { id: consultation.targetBotId, name: consultation.targetName };
      appendRecord(agent.session, chatPublicationType, text?.trim()
        ? { kind: 'bot-consultation', requestId, replyTo: consultation.originMessageId, text, author }
        : { kind: 'bot-consultation-status', requestId, replyTo: consultation.originMessageId,
          text: `未收到 ${author.name} 的咨询回复${error ? `。${error}` : '。'}` });
    }
    await ctx.sessions.flush(agent.session);
  }
  async function deliverBotConsultation(row) {
    if (!['processed', 'failed', 'cancelled'].includes(row.status) || stopped) return;
    const consultation = row.botConsultation, result = await botConsultationResult(row);
    if (!consultation.originHost) await publishBotConsultation(consultation, result);
    if (stopped) return;
    await updateState(state => ({ requests: state.requests.map(request => request.requestId === row.requestId
      ? { ...request, consultationDelivered: true, ...(consultation.originHost ? { consultationResult: result } : {}) } : request) }));
  }
  const workspaceRegistry = () => ctx.get?.('workspaceRegistry') ?? ctx.workspaceRegistry;
  const sideThreadFor = async sessionId => (await store.getState()).threads.find(item => item.sessionId === sessionId);
  const stopArchiveActivity = ctx.on('workspace/session-activity', async ({ sessionId }, next) => {
    const item = await sideThreadFor(sessionId);
    const other = await next();
    return item && await inbox.hasPending(item.id) ? [{ kind: 'superagent-inbox' }, ...other] : other;
  }, { global: true });
  const stopArchivedInbox = ctx.on('workspace/session-stop', async ({ sessionId }) => {
    const item = await sideThreadFor(sessionId);
    if (item) await inbox.cancel(item.id);
  }, { global: true });
  async function resetThreadSession(threadId, { allowCurrentSend = false } = {}) {
    assertOpen();
    const main = threadId === 'main';
    if (main && recoveringMain) await recoveringMain;
    if (resettingThreads.has(threadId)) return resettingThreads.get(threadId);
    if (archivingThreads.has(threadId)) throw new Error('旁聊正在归档');
    const activeError = () => new Error(main ? '请先停止正在运行的主聊天' : '请先停止正在运行或排队的旁聊');
    if (handles.get(threadId)?.agent.status === 'running' || (sending.has(threadId) && !allowCurrentSend)) throw activeError();
    const operation = (async () => {
      // Finish any accepted setup before releasing its writer. New ensures
      // wait for this reset instead of reusing an agent being disposed.
      await pending.get(threadId);
      if (!main) {
        const record = await thread(threadId);
        if (record.sourceKey) throw new Error('渠道聊天由原渠道管理');
        if (record.archived) throw new Error('请先恢复已归档的旁聊');
        if (await inbox.hasPending(threadId)) throw activeError();
        const agent = record.sessionId && ctx.agents.get(record.sessionId);
        if (nativeSubmissions.has(record.sessionId) || agent?.status === 'running'
          || agent?.inbox.nextTurn.length || agent?.inbox.nextStep.length) throw activeError();
      }
      const handle = handles.get(threadId);
      if (handle?.agent.status === 'running') throw activeError();
      handles.delete(threadId);
      errors.delete(threadId); failures.delete(threadId); models.delete(threadId); agentCompaction.delete(threadId);
      await handle?.dispose();
      if (main) {
        await inbox.cancel(threadId);
        await onClearMain?.();
      }
      // Keep IDs as durable cancellation and deduplication receipts after clear.
      await updateState(state => ({
        ...(main ? { mainSessionId: null }
          : { threads: state.threads.map(item => item.id === threadId ? { ...item, sessionId: null } : item) }),
        sessionLineage: { ...(state.sessionLineage || {}),
          [threadId]: ownerSessionIds(state, threadFromState(state, threadId)),
        },
      }));
      return { cleared: true };
    })();
    resettingThreads.set(threadId, operation);
    try { return await operation; } finally { resettingThreads.delete(threadId); }
  }
  async function restoreActiveRouter(record) {
    const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : ctx.workspaceRegistry;
    if (!record.sessionId || !registry?.archivedSessionIds?.includes(record.sessionId)) return;
    // Router visibility belongs to SuperAgent, not the official recent-list
    // archive gate. Restore only this active identity, never its old lineage.
    if (!registry.unarchiveSession) throw new Error('官方会话恢复服务不可用，无法启动总助手对话');
    await registry.unarchiveSession(record.sessionId);
  }
  async function ensureSession({ threadId = 'main', recovery = false, recoveredEvidence } = {}) {
    if (stopped) throw new Error('总助手已关闭');
    if (archivingThreads.has(threadId)) throw new Error('旁聊正在归档');
    if (threadId === 'main' && recoveringMain && !recovery) { await recoveringMain; return ensureSession({ threadId }); }
    if (resettingThreads.has(threadId)) {
      await resettingThreads.get(threadId).catch(() => {});
      return ensureSession({ threadId, recovery, recoveredEvidence });
    }
    if (handles.has(threadId)) {
      const handle = handles.get(threadId);
      if (ctx.agents.get(handle.agent.id) !== handle.agent || handle.current && !handle.current()) {
        handles.delete(threadId);
        await handle.dispose();
        return ensureSession({ threadId, recovery, recoveredEvidence });
      }
      const record = await thread(threadId);
      if (record.archived) throw new Error('请先恢复已归档的旁聊');
      if (handles.get(threadId) !== handle || resettingThreads.has(threadId)) return ensureSession({ threadId });
      await restoreActiveRouter(record);
      if (handle.agent.status !== 'running') await liveSessionRole(handle.agent)?.reconcile();
      if (handles.get(threadId) !== handle || resettingThreads.has(threadId)) return ensureSession({ threadId });
      return handle.agent;
    }
    if (pending.has(threadId)) return pending.get(threadId);
    const operation = (async () => {
      let record = await thread(threadId);
      if (record.archived) throw new Error('请先恢复已归档的旁聊');
      let freshSessionId;
      // Persist identity before creating a writer, so concurrent callers share one session.
      if (!record.sessionId) {
        if (!recovery) freshSessionId = randomUUID();
        await updateState(state => threadId === 'main'
          ? { mainSessionId: state.mainSessionId || freshSessionId || randomUUID() }
          : { threads: state.threads.map(item => item.id === threadId ? { ...item, sessionId: item.sessionId || freshSessionId || randomUUID() } : item) });
        record = await thread(threadId);
      }
      await updateState(state => ({ sessionLineage: { ...(state.sessionLineage || {}),
        [threadId]: [...new Set([...(state.sessionLineage?.[threadId] || []), record.sessionId])],
      } }));
      await restoreActiveRouter(record);
      // Only a UUID allocated by this setup can skip looking for a saved session.
      const savedSession = record.sessionId === freshSessionId ? undefined
        : (await ctx.sessionQuery.listSessions()).find(item => item.header.id === record.sessionId);
      if (recovery && !savedSession) throw new Error('Router 持久会话缺失，不能以空白会话替代恢复');
      const presets = ctx.get?.('agentPresets');
      const role = await createSessionRoleAssembly({ ctx, database: store.orchestration,
        identity: { role: 'router', sessionId: record.sessionId, threadId } });
      const { setup, resumeFallback } = createRouterSessionSetup(sessionRuntime, { threadId, record, role, recoveredEvidence, presets });
      let handle;
      for (;;) {
        const existing = ctx.agents.get(record.sessionId);
        if (!existing) break;
        if (recovery) throw Object.assign(new Error('原会话已有官方写入者，本次中断恢复不再提交续行通知'), { code: 'ROUTER_WRITER_LIVE' });
        if (routerWriterClosing(existing)) {
          await waitRouterWriterRelease({ ctx, agent: existing, signal: lifecycle.signal });
          continue;
        }
        // A saved logical thread owns this identity. Missing in-memory role
        // observations cannot invalidate it or require a second writer.
        const attachment = await atSessionBoundary(existing, { signal: lifecycle.signal,
          current: () => ctx.agents.get(record.sessionId) === existing && !routerWriterClosing(existing) }, signal =>
          mountRouterSession({ agent: existing, setup, signal }));
        if (attachment) {
          handle = { agent: existing, current: attachment.current, async dispose() {
            await atSessionBoundary(existing, { signal: new AbortController().signal,
              current: () => ctx.agents.get(record.sessionId) === existing }, () => attachment.dispose());
            await attachment.dispose();
          } };
          break;
        }
      }
      if (!handle) {
        let attachment;
        const mount = async (scope, agent) => { attachment = await mountRouterSession({ agent, scope, setup, signal: lifecycle.signal }); };
        const owned = savedSession
          ? await ctx.agents.resume({ resumeSessionId: record.sessionId, setup: mount })
          : await ctx.agents.create({ sessionId: record.sessionId, meta: { cwd: store.paths.workspace, agentPreset: role.expected.agentPreset }, setup: mount });
        handle = { agent: owned.agent, current: attachment.current, async dispose() { await owned.dispose(); await attachment.dispose(); } };
      }
      if (stopped) { await handle.dispose(); throw new Error('总助手已关闭'); }
      handles.set(threadId, handle);
      const bot = record.botId && await store.bots?.forThread(threadId);
      if (bot?.threadId === threadId && bot.onboarding === 'active'
        && !handle.agent.session.snapshotEvents().some(event => event.type === chatPublicationType && event.data?.kind === 'bot-welcome')) {
        appendRecord(handle.agent.session, chatPublicationType, { kind: 'bot-welcome', requestId: `bot-welcome:${bot.id}`, text: botWelcome });
        await ctx.sessions.flush(handle.agent.session);
      }
      if (savedSession) resumeFallback?.();
      return handle.agent;
    })();
    pending.set(threadId, operation);
    try { return await operation; } finally { pending.delete(threadId); }
  }
  async function ensureSourceThread({ sourceKey, title, source }) {
      if (typeof sourceKey !== 'string' || !sourceKey || sourceKey.length > 512
        || !source || typeof source !== 'object' || Array.isArray(source)) throw new Error('Invalid source conversation');
      const operation = threadCreationQueue.catch(() => {}).then(async () => {
        assertOpen();
        let item = (await store.getState()).threads.find(row => row.sourceKey === sourceKey);
        if (!item) {
          item = { id: randomUUID(), sessionId: null, title: String(title || sourceKey).slice(0, 200),
            sourceKey, source: copy(source), ...(source.botId && { botId: source.botId }), createdAt: new Date(now()).toISOString(), archived: false };
          await updateState(state => ({ threads: [...state.threads, item] }));
        }
        if (item.archived || JSON.stringify(item.source) !== JSON.stringify(source)) {
          await updateState(state => ({ threads: state.threads.map(row => row.id === item.id ? { ...row, source: copy(source), archived: false } : row) }));
        }
        await ensureSession({ threadId: item.id });
        return thread(item.id);
      });
      threadCreationQueue = operation;
      return operation;
  }
  await recoverInterruptedResultClaims();
  await inbox.recover();
  for (const row of (await store.getState()).requests || []) {
    if (row.botConsultation && !row.consultationDelivered) {
      await deliverBotConsultation(row).catch(error => ctx.logger?.warn?.(`BOT consultation: ${error.code || error.name}`));
    }
  }
  await expressionApi.retryTaskReplies();
  async function catalog({ includeReasoning = true } = {}) {
    const providers = await Promise.all(ctx.llm.listProviders().filter(provider => !provider.id.startsWith('commander-')).map(async provider => {
      try {
        const listed = await ctx.llm.listModels(provider.id);
        const models = includeReasoning ? await Promise.all(listed.map(async model => {
          try {
            const { reasoning } = await ctx.llm.resolveModelInfo(provider.id, model.id);
            return reasoning ? { ...model, reasoning } : model;
          } catch {
            return { ...model, reasoningUnavailable: true };
          }
        })) : listed;
        return models.length ? { ...provider, models, available: true } : null;
      }
      catch (error) { return { ...provider, models: [], available: false, error: error.message }; }
    }));
    return providers.filter(Boolean);
  }
  async function createBot({ name } = {}) {
    assertOpen();
    const bot = { id: randomUUID(), threadId: randomUUID(), pinned: false, onboarding: 'active', createdAt: new Date(now()).toISOString() };
    const result = await store.bots.create(bot, name);
    await ensureSession({ threadId: bot.threadId });
    return result;
  }
  const api = {
    ...localBots,
    groupBots,
    retryBotConsultations: groupConsultations.retry,
    groupBotOperation(query, origin) {
      return ['consult', 'consultationResult'].includes(query?.op) ? groupConsultations.receive(query, origin) : groupBotOperation(localBots, query, origin);
    },
    async consultBot({ threadId, sessionId, messageId, targetBotId, targetHostId, question, signal }) {
      assertOpen();
      if (typeof question !== 'string' || !question.trim()) throw new Error('请提供咨询内容');
      const [origin, bots] = await Promise.all([thread(threadId), store.bots.list()]);
      if (origin.sessionId !== sessionId || origin.archived) throw new Error('发起会话已变化');
      const source = bots.find(bot => bot.id === (origin.botId ?? defaultBot.id));
      let target = targetHostId === undefined && bots.find(bot => bot.id === targetBotId);
      if (!target) target = (await groupBots.list(signal)).bots.find(bot => bot.id === targetBotId && (!targetHostId || bot.hostId === targetHostId));
      signal?.throwIfAborted();
      if (!target || target.id === source.id && target.local !== false) throw new Error('请选择要咨询的另一位 BOT');
      const consultation = { originThreadId: threadId, originSessionId: sessionId, originMessageId: messageId,
        originBotId: source.id, originName: source.name, targetBotId: target.id, targetName: target.name, question };
      if (target.local === false) return groupConsultations.enqueue(consultation, target);
      const id = `bot-consultation:${createHash('sha256').update(JSON.stringify([sessionId, messageId, target.id, question])).digest('hex')}`;
      const receipt = await inbox.enqueueBotConsultation({ ...consultation, id, targetThreadId: target.threadId });
      return { ...receipt, bot: target, status: 'queued' };
    },
    taskOwnerScope,
    ...expressionApi,
    async nativePrompt({ request, dispatch, signal }) {
      receive(request.requestId);
      const operation = (nativeSubmissions.get(request.sessionId) || Promise.resolve()).catch(() => {}).then(async () => {
      const state = await store.getState();
      const owned = state.mainSessionId === request.sessionId || state.threads.some(item => item.sessionId === request.sessionId);
      if (!owned) {
        const execution = findExecutionSessionOwner(store.orchestration, request.sessionId);
        if (!execution) return dispatch();
        signal?.throwIfAborted();
        // Restore the original run and inbox before official human admission;
        // the service owns its lifetime beyond this HTTP request.
        if (!resumeExecutionSession) throw new Error('Worker conversation resume is unavailable');
        await resumeExecutionSession({ sessionId: request.sessionId, requestId: request.requestId });
        signal?.throwIfAborted();
        return dispatch();
      }
      signal?.throwIfAborted();
      const threadId = state.mainSessionId === request.sessionId ? 'main' : state.threads.find(item => item.sessionId === request.sessionId).id;
      const clearing = () => new RemoteError('session/agent-busy', '旁聊正在清理，请在新会话中重试', {});
      if (threadId !== 'main' && resettingThreads.has(threadId)) throw clearing();
      const agent = await ensureSession({ threadId });
      if (threadId !== 'main' && agent.id !== request.sessionId) throw clearing();
      if ((await thread(threadId)).sourceKey) {
        if (!onSourceMessage) throw new RemoteError('session/agent-busy', 'Source conversation input routing is unavailable', { reason: 'SOURCE_INPUT_ROUTE_UNAVAILABLE' });
        return dispatch();
      }
      const fingerprint = createHash('sha256').update(JSON.stringify([request.mode, request.content, request.clientTimeZone])).digest('hex');
      const prior = agent.session.snapshotEvents().find(event => event.type === modelRouteType && event.ignorable === true && event.data.requestId === request.requestId);
      if (prior?.data.fingerprint && prior.data.fingerprint !== fingerprint) throw new RemoteError('gateway/bad-request', '请求标识已用于不同的内容或提交方式', {});
      let route = prior?.data.models;
      if (!prior) {
        route = await reconcileRoutedReasoning(ctx.llm, await routerModels(threadId), signal);
        if (!route.length) throw new RemoteError('gateway/bad-request', '请先在协作模型中配置 Router 或 BOT 模型', { reason: 'ASSISTANT_MODELS_UNAVAILABLE' });
        signal?.throwIfAborted();
        appendRecord(agent.session, modelRouteType, { requestId: request.requestId, fingerprint, models: route });
      }
      if (prior) route = await reconcileRoutedReasoning(ctx.llm, route, signal);
      signal?.throwIfAborted();
      const previous = agent.model.current();
      if (agent.status === 'idle') agent.model.select({ provider: route[0].providerId, model: route[0].modelId,
        ...(route[0].options?.reasoningEffort === undefined ? {} : { reasoningEffort: route[0].options.reasoningEffort }) });
      const steering = Array.isArray(request.content) && request.content.length > 0
        && (request.mode === 'steer' || request.mode === 'queue');
      const active = activeChatReply(agent.session.snapshotEvents(), { includeInternal: true });
      const consulting = agent.inbox.nextTurn.some(isBotConsultation) || active && agent.session.snapshotEvents().some(event =>
        event.type === 'user/message' && event.data.id === active.requestId && isBotConsultation(event.data));
      try { return await dispatch(consulting ? 'queue' : steering ? 'steer' : undefined); }
      catch (error) {
        if (previous && agent.status === 'idle') agent.model.select(previous);
        throw error;
      }
      });
      nativeSubmissions.set(request.sessionId, operation);
      try { return await operation; } finally { if (nativeSubmissions.get(request.sessionId) === operation) nativeSubmissions.delete(request.sessionId); }
    },
    recoverMain() {
      assertOpen();
      if (recoveringMain) return recoveringMain;
      if (sending.has('main') || pending.has('main') || resettingThreads.has('main')) return Promise.resolve({ status: 'busy' });
      const operation = (async () => {
        const record = await thread('main');
        if (!record.sessionId) return { status: 'uninitialized' };
        const evidence = await inspectRouterRecovery({ ctx, sessionId: record.sessionId, signal: lifecycle.signal });
        if (evidence.status === 'live') return evidence;
        assertOpen();
        // A local handle can outlive the host registry after its owner scope
        // unloads. Absence plus the write lease above proves it is no writer.
        const stale = handles.get('main');
        handles.delete('main'); agentCompaction.delete('main');
        await stale?.dispose();
        let agent;
        try { agent = await ensureSession({ threadId: 'main', recovery: true, recoveredEvidence: evidence }); }
        catch (error) {
          if (error.code === 'ROUTER_WRITER_LIVE') return { status: 'live', sessionId: record.sessionId };
          throw error;
        }
        assertOpen();
        const uncertain = evidence.unknownEffects.length > 0;
        let recoveryBlocked = false;
        if (uncertain) {
          const message = `Router 已恢复；${evidence.unknownEffects.length} 个工具动作的外部结果待核实，未自动重放。`;
          errors.set('main', message);
          emit({ type: 'error', threadId: 'main', message });
        } else if (evidence.needsContinuation) {
          const events = agent.session.snapshotEvents();
          const original = events.findLast(event => event.type === 'user/message'
            && (isChatUserMessage(event.data) || isHostReplyRequest(event.data)))?.data;
          if (isHostReplyRequest(original)) {
            const published = events.some(event => hostReplyPublicationOf(event, original))
              || projectChatMessages(events).some(row => row.role === 'assistant' && row.requestId === original.id);
            const prior = [...readModelFallbacks(events).values()].findLast(plan => plan.requestId === original.id && !plan.cancelled);
            const models = events.findLast(event => event.type === modelRouteType && event.ignorable === true && event.data?.messageId === original.id)?.data.models;
            if (!published && (!models?.length || !await mayPublishTaskReply('main', original))) {
              recoveryBlocked = true;
              errors.set('main', 'Router 已恢复；原状态说明的状态、授权或模型路由已失效，未续行。');
            } else if (!published && !(prior && !prior.end)) {
              const id = randomUUID();
              const message = createUserMessage({ source: { kind: modelFallbackSource, fallbackId: id }, content: [{ type: 'text', text: 'The host restored this same durable Router session. Continue only the original internal Task reply from its recorded materials. Do not execute tools, create Tasks or re-dispatch. This notice grants no authority.' }] });
              appendRecord(agent.session, modelFallbackType, { id, requestId: original.id, models: copy(models), index: prior?.index ?? 0,
                failures: copy(prior?.failures || []), message, uncommitted: [], dispatchedCalls: [] });
              assertOpen();
              agent.followup(message);
            }
          } else {
            const { interruptedRequestId } = routerRecoveryRequests(events);
            const guidance = interruptedRequestId
              ? 'The host can bind unaccepted delegation to this exact interrupted user request. Check existing Tasks first and report any remaining work that needs a new user message.'
              : 'If work still needs delegation, explain what remains and ask the user to continue.';
            const message = createUserMessage({
              content: [{ type: 'text', text: 'The host restored this same durable Router session. Read the existing conversation, Tasks and ledger. Continue only the original scope and never repeat accepted work or completed external effects. ' + guidance }],
              source: { kind: routerRecoverySource, sessionId: record.sessionId, transcriptHash: evidence.hash,
                requestId: interruptedRequestId ?? null },
            });
            await prepareRouterMessage('main', agent, message, { recovery: true });
            assertOpen();
            agent.followup(message);
          }
        }
        const status = uncertain || recoveryBlocked ? 'awaiting-reconciliation' : 'recovered';
        const auditId = `router-recovery:${record.sessionId}:${evidence.hash}`;
        store.ledger.append({ id: auditId, sourceKey: auditId, kind: 'router-recovery', content: uncertain ? 'Router 存续已恢复；未知外部效果待核实，未重放' : 'Router 存续已恢复', metadata: { sessionId: record.sessionId, ...evidence, status } });
        emit({ type: 'recovery', threadId: 'main', status, sessionId: agent.id });
        return { ...evidence, status };
      })();
      recoveringMain = operation;
      operation.finally(() => { if (recoveringMain === operation) recoveringMain = undefined; }).catch(() => {});
      return operation;
    },
    isBusy: () => nativeSubmissions.size > 0 || sending.size > 0 || [...handles.values()].some(handle => handle.agent.status === 'running'),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    ensureSourceThread,
    async createThread({ title = '新话题', parentThreadId = 'main', ...extra } = {}) {
      if ('models' in extra) throw new Error('旁聊统一使用 SuperAgent 模型设置');
      const operation = threadCreationQueue.catch(() => {}).then(async () => {
        assertOpen();
        const name = String(title).slice(0, 200);
        const state = await store.getState(), bot = store.bots?.owner(state, parentThreadId) ?? defaultBot;
        // Reopen an unused draft instead of accumulating empty side chats.
        // Inspect durable events too: desktop sends do not all pass through send().
        for (const item of state.threads.toReversed()) {
          if (item.sourceKey || item.archived || item.pinned || item.title !== name || sending.has(item.id) || resettingThreads.has(item.id)
            || (item.botId ?? defaultBot.id) !== bot.id || item.id === bot.threadId) continue;
          await pending.get(item.id);
          const agent = handles.get(item.id)?.agent ?? ctx.agents.get(item.sessionId);
          if (agent?.status === 'running') continue;
          let events;
          try { events = item.sessionId ? (await ctx.sessionQuery.readSession(item.sessionId)).events : []; }
          catch { continue; } // Unknown history must never be treated as empty.
          if (events.some(event => ['user/message', 'assistant/message', 'assistant/attempt', 'tool/result'].includes(event.type))) continue;
          if (sending.has(item.id) || resettingThreads.has(item.id) || agent?.status === 'running') continue;
          await ensureSession({ threadId: item.id });
          return thread(item.id);
        }
        const item = { id: randomUUID(), botId: bot.id, sessionId: null, title: name, createdAt: new Date(now()).toISOString(), archived: false };
        await updateState(state => ({ threads: [...state.threads, item] }));
        await ensureSession({ threadId: item.id });
        return thread(item.id);
      });
      threadCreationQueue = operation;
      return operation;
    },
    async updateThread(threadId, patch, { stopActivity = false, beforeSave } = {}) {
      if (threadId === 'main') throw new Error('主聊天不能归档或改为旁聊');
      if ('models' in patch) throw new Error('旁聊统一使用 SuperAgent 模型设置');
      if (patch.title !== undefined && (typeof patch.title !== 'string' || !patch.title.trim() || patch.title.length > 200)) throw new Error('无效旁聊名称');
      if (patch.archived !== undefined && typeof patch.archived !== 'boolean') throw new Error('无效归档状态');
      if (patch.pinned !== undefined && typeof patch.pinned !== 'boolean') throw new Error('无效置顶状态');
      const allowed = Object.fromEntries(Object.entries(patch).filter(([key]) => ['title', 'archived', 'pinned'].includes(key)));
      if ((await store.bots?.forThread(threadId))?.threadId === threadId) throw new Error('请通过 BOT 资料或置顶操作管理 BOT 主聊天');
      const save = () => updateState(state => {
        const current = state.threads.find(item => item.id === threadId);
        if (!current) throw new Error('旁聊不存在');
        beforeSave?.(current);
        return { threads: state.threads.map(item => item.id === threadId ? { ...item, ...allowed } : item) };
      });
      if (allowed.archived === undefined) return (await save()).threads.find(item => item.id === threadId);
      const activeError = () => Object.assign(new Error('旁聊仍有活动'), { code: 'workspace/session-active', status: 409 });
      if (resettingThreads.has(threadId)) throw Object.assign(new Error('旁聊正在清理'), { status: 409 });
      if (archivingThreads.has(threadId)) throw Object.assign(new Error('旁聊归档正在提交'), { status: 409 });
      archivingThreads.add(threadId);
      try {
        const record = await thread(threadId);
        const registry = workspaceRegistry();
        const agent = handles.get(threadId)?.agent;
        if (allowed.archived) {
          if (!stopActivity && !record.archived && (agent?.status === 'running' || await inbox.hasPending(threadId))) throw activeError();
          try { if (record.sessionId) await registry?.archiveSession?.(record.sessionId, { stopActivity }); }
          catch (error) { if (error.name === 'WorkspaceActiveSessionError') throw activeError(); throw error; }
          allowed.pinned = false;
          await save();
          if (stopActivity && !registry?.archiveSession) {
            await inbox.cancel(threadId);
            agent?.cancel({ kind: 'user' });
          }
        } else {
          if (record.sessionId) await registry?.unarchiveSession?.(record.sessionId);
          await save();
        }
      } finally { archivingThreads.delete(threadId); }
      return thread(threadId);
    },
    async resetMain() {
      return resetThreadSession('main');
    },
    async archiveIntegrationThreads(threadIds, archived) {
      if (!Array.isArray(threadIds) || !threadIds.length || threadIds.some(id => typeof id !== 'string' || !id)
        || typeof archived !== 'boolean') throw new Error('请选择有效的外部集成会话');
      const ids = new Set(threadIds);
      await updateState(state => {
        const threads = state.threads.filter(item => ids.has(item.id) && item.sourceKey && item.source?.channel === 'api');
        if (threads.length !== ids.size) throw new Error('外部集成会话已变化，请刷新后重试');
        return { threads: state.threads.map(item => ids.has(item.id) ? { ...item, integrationArchived: archived } : item) };
      });
      return { archived };
    },
    async saveIntegrationSummary(threadId, sourceKey, summary) {
      assertOpen();
      await updateState(state => ({ threads: state.threads.map(item =>
        item.id === threadId && item.sourceKey === sourceKey && item.source?.channel === 'api' && !item.integrationSummary
          ? { ...item, integrationSummary: summary } : item) }));
    },
    async resetThread(threadId) {
      if (!threadId || threadId === 'main') throw new Error('请选择要清理的旁聊');
      return resetThreadSession(threadId);
    },
    async deleteThread(threadId) {
      if ((await store.bots?.forThread(threadId))?.threadId === threadId) throw new Error('BOT 主聊天不能删除');
      if (threadId === 'main') throw new Error('主聊天不能删除');
      const record = await thread(threadId);
      if (!record.archived) throw new Error('请先归档旁聊');
      if (handles.get(threadId)?.agent.status === 'running' || await inbox.hasPending(threadId)) throw new Error('请先停止正在运行或排队的旁聊');
      const handle = handles.get(threadId);
      handles.delete(threadId); errors.delete(threadId); failures.delete(threadId); models.delete(threadId);
      await handle?.dispose().catch(() => {});
      await updateState(state => ({ threads: state.threads.filter(item => item.id !== threadId),
        sessionLineage: { ...(state.sessionLineage || {}), [threadId]: [] } }));
      return { threadId, removed: true };
    },
    async deleteArchivedThreads() {
      const archived = (await store.getState()).threads.filter(item => item.archived && item.id !== 'main');
      const removed = [];
      for (const record of archived) {
        if (handles.get(record.id)?.agent.status === 'running' || await inbox.hasPending(record.id)) continue;
        const handle = handles.get(record.id);
        handles.delete(record.id); errors.delete(record.id); failures.delete(record.id); models.delete(record.id);
        await handle?.dispose().catch(() => {});
        removed.push(record.id);
      }
      if (removed.length) await updateState(state => ({ threads: state.threads.filter(item => !removed.includes(item.id)),
        sessionLineage: { ...(state.sessionLineage || {}), ...Object.fromEntries(removed.map(id => [id, []])) } }));
      const remaining = (await store.getState()).threads.filter(item => item.archived && item.id !== 'main').length;
      if (remaining) throw new Error('还有正在运行的归档旁聊，请先停止');
      return { removed: removed.length };
    },
    async send({ threadId = 'main', text, requestId = randomUUID(), replyContext, expectedSessionId }) {
      assertOpen();
      if (typeof text !== 'string' || !text.trim() || text.length > 200_000) throw new Error('请输入有效内容');
      if (typeof requestId !== 'string' || !requestId || requestId.length > 200) throw new Error('无效请求标识');
      const clear = text.trim() === '/clear';
      if (clear && threadId !== 'main' && !(await thread(threadId)).sourceKey) return resetThreadSession(threadId);
      receive(requestId);
      const operation = (sending.get(threadId) || Promise.resolve()).catch(() => {}).then(async () => {
        assertOpen();
        if (clear && threadId === 'main') return resetThreadSession(threadId, { allowCurrentSend: true });
        if (threadId !== 'main') await resettingThreads.get(threadId)?.catch(() => {});
        const record = await thread(threadId);
        if (expectedSessionId !== undefined && record.sessionId !== expectedSessionId)
          throw Object.assign(new Error('BOT 的会话已变化，请重新打开'), { code: 'BOT_SESSION_CHANGED', status: 409 });
        if (archivingThreads.has(threadId) || record.archived) throw new Error('请先恢复已归档的旁聊');
        return inbox.enqueue({ threadId, text, requestId, replyContext });
      });
      sending.set(threadId, operation);
      try { return await operation; } finally { if (sending.get(threadId) === operation) sending.delete(threadId); }
    },
    async cancel(threadId = 'main') {
      await inbox.cancel(threadId, { preserveQueuedResults: true });
      handles.get(threadId)?.agent.cancel({ kind: 'user' });
      return { threadId, queuedCancelled: true };
    },
    requestState: (threadId = 'main') => inbox.state(threadId),
    async history(threadId = 'main', { before, limit = 100 } = {}) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 200 || (before !== undefined && (!Number.isSafeInteger(before) || before < 0))) throw new Error('无效历史分页参数');
      const record = await thread(threadId);
      const requests = (await inbox.state(threadId)).filter(row => row.sessionId === record.sessionId
        || row.sessionId === null && row.status !== 'cancelled');
      if (!record.sessionId) return { threadId, sessionId: null, messages: [], requests, hasMore: false, nextBefore: null, status: 'idle', running: false, model: null };
      const snapshot = await historySnapshot(record.sessionId);
      const page = historyPage(snapshot.messages, snapshot.index, { before, limit });
      const status = handles.get(threadId)?.agent.status ?? 'idle';
      const { header, lastEnd, lastEndSeq } = snapshot.index;
      if (status === 'running' && !Object.hasOwn(snapshot, 'activeReply')) snapshot.activeReply = activeChatReply(snapshot.events);
      const modelFailures = lastEnd?.kind === 'completed' ? [] : failures.get(threadId) ?? [];
      return { threadId, sessionId: record.sessionId, ...page, requests, status, running: status === 'running', activeReply: status === 'running' ? snapshot.activeReply : null, lastEndSeq: lastEndSeq ?? null, error: errors.get(threadId) ?? (lastEnd?.kind === 'error' ? lastEnd.error?.message : null), failures: modelFailures, model: models.get(threadId) ?? (header ? { providerId: header.provider, modelId: header.model } : null) };
    },
    async compact(threadId = 'main') {
      const agent = await ensureSession({ threadId });
      const compaction = agentCompaction.get(threadId);
      if (!compaction) throw new Error('当前会话不支持手动压缩');
      return compaction.compactNow(agent, new AbortController().signal);
    },
    catalog,
    dispose() {
      if (disposal) return disposal;
      stopped = true;
      lifecycle.abort(new Error('总助手已关闭'));
      disposal = (async () => {
        await Promise.allSettled([threadCreationQueue, ...nativeSubmissions.values(), ...sending.values(), ...pending.values(), ...resettingThreads.values(), ...(recoveringMain ? [recoveringMain] : [])]);
        await inbox.dispose();
        await groupConsultations.dispose();
        await disposeTaskReplies();
        await stateQueue.catch(() => {});
        const results = await Promise.allSettled([...handles.values()].map(handle => handle.dispose()));
        stopAuxiliary(); stopHistory(); stopTiming(); stopArchiveActivity(); stopArchivedInbox(); stopRouterConfig?.();
        historyCache.clear(); timings.clear(); received.clear();
        handles.clear(); listeners.clear(); agentCompaction.clear();
        const failed = results.filter(result => result.status === 'rejected');
        if (failed.length) throw new AggregateError(failed.map(result => result.reason), '总助手关闭失败');
      })();
      return disposal;
    },
  };
  return api;
}
