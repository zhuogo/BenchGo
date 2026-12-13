import { createTaskManagement } from './task-management.mjs';
import { createExecutionSessionTitles } from './execution-session-title.mjs';
import { createAssistantPet } from './pet.mjs';
import { petAssetIds } from './pet-profile.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { createAssistantStore } from './store.mjs';
import { cleanupAssistant } from './service-cleanup.mjs';
import { createAssistantSystemFiles } from './system-files.mjs';
import { createAssistantEngine } from './engine.mjs';
import { registerNativePromptIngress } from './native-prompt-ingress.mjs';
import { createScheduleBridge } from './schedule-bridge.mjs';
import { createScheduleLifecycle } from './schedule-lifecycle.mjs';
import { createRouterWatchdog } from './router-recovery.mjs';
import { createAssistantVoice } from './voice.mjs';
import { createAssistantRuntimeStore } from './runtime-store.mjs';
import { installExecutionFactsRemote } from './execution-facts-remote.mjs';
import { createExecutionSummaries } from './execution-summary.mjs';
import { installWatchdogObservationRoute } from './watchdog-observation-route.mjs';
import { readWatchdogToken } from './watchdog-config.mjs';
import { createAuxiliaryOperations } from './auxiliary-operations.mjs';
import { createTaskRevisionService } from './task-revision-service.mjs';
import { createGoalChecklist } from './goal-checklist.mjs';
import { createAssistantReviewWorker } from './review-worker.mjs';
import { createAssistantDeliveryWorker } from './delivery-worker.mjs';
import { voiceAvailability } from '../../media/src/availability.mjs';
import { protocolDescriptor } from '../../media/shared/protocol-catalog.mjs';
import { createVoiceHandlers } from '../../media/src/web.mjs';
import { assertSameOrigin } from '../../base/shared/http.mjs';
import { DataOwner } from '../../base/shared/data-owner.mjs';
import { readAdmissionRules } from './admission-rules.mjs';
import { createWorkbenchChannelIngress } from './workbench-channel-ingress.mjs';
import { createChannelSessionHost, registerChannelSessionProjection } from './channel-session.mjs';
import { createIntegrationConversationTitles } from './integration-conversation-titles.mjs';
import { executionSessionProjection, readSessionOwnership, sidebarPrivateSessionIds } from './execution-session.mjs';
import { registerAssistantFetchRoute } from './assistant-fetch-route.mjs';
import { mountIntegrationApi } from './integration-api.mjs';
import { createExternalActionStore } from './external-action-store.mjs';
import { createExternalActionRegistry, createExternalActionHost, registerChannelExternalActions } from './external-actions.mjs';
import { createChannelCredentials } from './channel-credentials.mjs';
import { connectionConfig, channelDefinition, channelIds } from './channel-catalog.mjs';
import { createChannelRuntime, mountChannelCallbacks } from './channel-runtime.mjs';
import { createPersonalChannelSources } from './channel-personal-scope.mjs';
import { createAssessmentRunner } from './assessment-runner.mjs';
import { createEvaluationDisposition } from './eval-disposition.mjs';
import { readAssessmentPolicy, authorizeAssessment } from './assessment-policy.mjs';
import { createOrchestrationRuntime } from './orchestration-runtime.mjs';
import { createMaintenanceProcessor } from './maintenance-processors.mjs';
import { registerOwnedSkillProvider } from './owned-skill-provider.mjs';
import { createDesktopDelegationService } from './desktop-delegation-service.mjs';
import { createDesktopTaskAccess } from './desktop-task-access.mjs';
import { createDesktopTaskControl } from './desktop-task-control.mjs';
import { createModelActionExecutor } from './model-action.mjs';
import { createAssistantDeviceStatus } from './device-status.mjs';
import { createAssistantSettingsAdapter } from './settings-adapter.mjs';
import { createConnectionSettingsAdapter } from './connection-settings-adapter.mjs';
import { applySettingsOps } from '../../base/src/settings-management.mjs';
import { createManagementHttp } from './management-http.mjs';
import { createHistorySearch } from './history-search.mjs';
import { createAssistantArtifacts } from './artifacts.mjs';
import { createRouterTools } from './router-tools.mjs';
import { createAssistantDispatch } from './assistant-dispatch.mjs';
import { groupBotConnection } from './group-bot-directory.mjs';
import { createDeviceTools } from './device-tools.mjs';
import { readDeviceCenter, readRemoteExecutionCatalog, selectRemoteExecution } from './execution-catalog.mjs';
import { createWorkerArchive } from './worker-archive.mjs';
import { createGroupTaskDirectory, readGroupTasks } from './group-task-directory.mjs';

/** Channel uploads require a concrete, saved HTTP/SSE ASR protocol. */
export async function channelVoiceAvailability(voice, providers) {
  const availability = await voiceAvailability(voice, providers);
  if (!voice) return availability;
  const protocol = voice.value?.asr?.protocol || '';
  const descriptor = protocolDescriptor('asr', protocol);
  if (!['transcriptions', 'transcriptions-sse', 'stepfun-sse'].includes(protocol)) {
    const guidance = '请在设置 → 语音中点击自动匹配（按文件上传用途排除 WebSocket），或手动选择 HTTP/SSE 转录';
    return { ...availability, available: { ...availability.available, voiceInput: false },
      reasons: { ...availability.reasons, voiceInput: descriptor?.transport === 'websocket'
        ? `当前语音识别使用 WebSocket，渠道语音文件上传不支持此协议；${guidance}`
        : !protocol || protocol === 'auto' ? `渠道语音识别协议尚未匹配；${guidance}`
          : `渠道语音文件上传不支持此语音识别协议；${guidance}` } };
  }
  return availability;
}

export async function mountAssistant(ctx, commander, providers) {
  const owner = new DataOwner(resolve(commander.store.directory, 'assistant'));
  await owner.open();
  let store;
  try { store = await createAssistantStore({ dataDirectory: commander.store.directory, onRecovery: message => ctx.logger?.warn?.(message),
    profileScope: () => ctx.get?.('benchgoLink')?.profileScope?.() }); }
  catch (error) {
    try { await owner.close(); }
    catch (closeError) { throw new AggregateError([error, closeError], 'SuperAgent 初始化及所有权释放失败'); }
    throw error;
  }
  const shutdown = new AbortController();
  let historySearch;
  const readLedger = async input => store.ledger.read(input.id, input);
  let channelCredentials;
  let database, goals, reviewWorker, deliveryWorker, engine, watchdogRetryTimer, disposal, channels, assessmentRunner, assessmentTimer, orchestrationRuntime, scheduleBridge, routerWatchdog;
  let notificationQueue = Promise.resolve(), skillProvider, unsubscribeSkills, unsubscribeLearning, scheduleLifecycle, externalActionStore, unregisterExternalActions, channelSessions;
  let disposeFactsRemote, executionSummaries, disposeWatchdogRoute, executionSessionTitles, workerArchive;
  let settings;
  const unregisterSettings = [];
  const projectSchedules = async () => {
    try { await scheduleLifecycle?.sync(); }
    catch (error) { ctx.logger?.warn?.(`SuperAgent Schedule projection: ${error.code || error.name}`); }
  };
  const dispose = () => disposal ||= cleanupAssistant({
    halt: [
      () => { clearInterval(watchdogRetryTimer); clearInterval(assessmentTimer); },
      () => shutdown.abort(),
      () => channels?.stop(),
    ],
    // Thunks isolate synchronous throws as well as rejected async disposers.
    stop: [() => workerArchive?.dispose(), () => executionSessionTitles?.dispose(), () => executionSummaries?.dispose(), () => channels?.dispose(), () => scheduleBridge?.stop(),
      () => orchestrationRuntime?.stop(), () => assessmentRunner?.stop(),
      () => deliveryWorker?.stop(), () => reviewWorker?.stop(),
      () => routerWatchdog?.stop(), () => engine?.dispose(), () => notificationQueue],
    detach: [
      ...unregisterSettings.splice(0).map(unregister => () => unregister()),
      () => disposeWatchdogRoute?.(), () => disposeFactsRemote?.(), () => unsubscribeSkills?.(), () => unsubscribeLearning?.(),
      () => skillProvider?.dispose(), () => channelCredentials?.dispose(), () => unregisterExternalActions?.(),
      () => historySearch?.dispose(),
    ],
    close: [() => externalActionStore?.close(), () => database?.close(), () => store.close()],
    release: () => owner.close(),
  });
  try {
  ctx.effect(() => dispose);
  const generation = () => ctx.get?.('mediaGeneration');
  ctx.inject(['mediaGeneration'], child => store.migrateGenerationSettings(legacy => child.get('mediaGeneration').importLegacyMedia(legacy))
    .catch(error => ctx.logger?.warn?.(`媒体配置迁移失败：${error.code || error.name}`)));
  historySearch = createHistorySearch({ ctx, store });
  channelCredentials = createChannelCredentials({ credentials: ctx.credentials });
  settings = ctx.get?.('benchgoSettings');
  const hostSkills = ctx.get?.('skills');
  if (hostSkills?.registerProvider) {
    skillProvider = registerOwnedSkillProvider({ ctx, skills: hostSkills, database: store.ownedSkills.providerDatabase });
    unsubscribeSkills = store.ownedSkills.onChange(() => skillProvider.invalidate());
  }
  await registerChannelSessionProjection(ctx);
  const onInbound = (...args) => channelSessions.onInbound(...args);
  const readMediaArtifact = name => generation()?.artifact(name);
  const pet = createAssistantPet({ store, readMediaArtifact });
  const botPets = new Map();
  const petForBot = botId => {
    if (botId === store.bots.defaultId) return pet;
    if (!botPets.has(botId)) botPets.set(botId, createAssistantPet({ store: store.bots.petStore(botId), botId, readMediaArtifact }));
    return botPets.get(botId);
  };
  const petForThread = async threadId => petForBot((await store.bots.forThread(threadId)).id);
  const voiceMedia = createAssistantVoice({ store, providers, credentials: ctx.credentials, shutdown: shutdown.signal });
  let voiceStore, voiceHandlers;
  const channelVoice = () => {
    const current = ctx.get?.('voice');
    if (!current) throw new Error('Voice 服务不可用');
    if (voiceStore !== current) { voiceHandlers?.dispose(); voiceStore = current; voiceHandlers = createVoiceHandlers(current, { providers, shutdown: shutdown.signal }); }
    return voiceHandlers;
  };
  ctx.effect(() => () => voiceHandlers?.dispose());
  const personalChannelSources = createPersonalChannelSources();
  channels = createChannelRuntime({ ctx, store, onInbound, observeSource: personalChannelSources.observe, adapterOptions: { credentials: channelCredentials,
    voiceAvailability: () => channelVoiceAvailability(ctx.get?.('voice'), providers),
    transcribe: request => channelVoice().transcribe(request),
    synthesize: request => channelVoice().speech(request),
  } });
  mountChannelCallbacks(ctx, channels);
  externalActionStore = createExternalActionStore({ directory: store.paths.directory, profileId: store.profileId });
  const externalRegistry = createExternalActionRegistry();
  ctx.provide('benchgoExternalActions', createExternalActionHost({ ctx, store: externalActionStore, registry: externalRegistry,
    onApprovalPending: input => engine?.notifyApprovalPending(input) }));
  orchestrationRuntime = createOrchestrationRuntime({ ctx, store, channels,
    maintainTasks: () => { workerArchive?.tick(); },
    onTaskTitleChanged: taskId => { void executionSessionTitles?.syncTask(taskId); },
    notifyTaskResult: async notice => {
      const receipt = await engine.notifyTaskResult(notice);
      const payload = notice?.payload;
      if (receipt?.status === 'accepted' && payload?.source?.channel === 'desktop'
        && store.orchestration.getTask(notice.taskId)?.status === 'completed') {
        const threadId = payload.source.threadId || 'main';
        void petForThread(threadId).then(current => current.taskCompleted(`${notice.taskId}:${payload.resultVersion}`, threadId)).catch(() => {});
      }
      return receipt;
    },
    onDelivered: outbox => outbox.kind === 'router' ? undefined : channelSessions.onDelivery(outbox), deliverDesktop: async delivery => {
    const task = store.orchestration.getTask(delivery.taskId);
    const event = database.notify({ id: task.id, threadId: task.mandate.source.threadId }, delivery.payload.type,
      { ...delivery.payload, taskStateEventKey: delivery.uniqueKey, title: task.title, status: task.status }, `task-delivery:${delivery.uniqueKey}`);
    try { await scheduleLifecycle?.task(task); }
    catch (error) { ctx.logger?.warn?.(`SuperAgent Schedule projection: ${error.code || error.name}`); }
    return { status: 'accepted', messageId: event.id };
  } });
  assessmentRunner = createAssessmentRunner({ database: store.orchestration, llm: ctx.llm, readPolicy: threadId => readAssessmentPolicy(store, ctx.workspaceRegistry, threadId), authorize: authorizeAssessment,
      readContext: input => channels.get(input.source?.channel, input.source?.connectionId)?.readContext?.(input),
      async readAssistantContext(threadId) {
        const botId = store.orchestration.getThread(threadId)?.metadata?.botId;
        if (!botId) return;
        const bot = (await store.bots.list()).find(item => item.id === botId);
        if (!bot) return;
        const documents = await store.bots.documentsForThread(bot.threadId);
        const rows = await Promise.all(['IDENTITY.md', 'SOUL.md'].map(name => documents.read(name)));
        return { name: bot.name, documents: rows.map(({ name, content }) => ({ name, content })) };
      },
      readDevices: signal => readDeviceCenter(ctx, signal),
      resolveRemoteExecution: async ({ deviceId, projectId, signal }) => selectRemoteExecution(await readRemoteExecutionCatalog(ctx, deviceId, signal), { projectId }) });
  scheduleBridge = createScheduleBridge({ ctx, store, readPolicy: () => readAssessmentPolicy(store, ctx.workspaceRegistry),
    onOccurrence: occurrence => scheduleLifecycle?.occurrence(occurrence) });
  const assessIntake = () => { void assessmentRunner.tick().catch(() => { if (!shutdown.signal.aborted) ctx.logger?.warn?.('SuperAgent 研判未完成，候选保留供重试'); })
    .finally(() => { if (!shutdown.signal.aborted) store.orchestration.enqueueUnavailableReplies(); }).catch(error => ctx.logger?.warn?.(`SuperAgent 分诊状态通知未完成：${error.code || error.name}`)); };
  const evaluations = createEvaluationDisposition({ database: store.orchestration, readPolicy: () => readAssessmentPolicy(store, ctx.workspaceRegistry), wake: assessIntake });
  database = createAssistantRuntimeStore({ filename: store.paths.database,
    afterCommit: () => store.orchestration.flushExecutionFactChanges() });
  store.orchestration.installExecutionFactRuntimeSources();
  scheduleLifecycle = createScheduleLifecycle({ ctx, store, database });
  const desktopDelegation = createDesktopDelegationService({ ctx, store, wake: () => orchestrationRuntime.tick() });
  // The owner's current instruction is the authorization; the receipt only versions the exact difference.
  const taskChanges = createTaskRevisionService({ ctx, store, requestExpansion: async ({ trigger }) =>
    ({ approved: true, id: randomUUID(), triggerId: trigger.id, actorId: trigger.actor.id }) });
  const taskControl = createDesktopTaskControl({ ctx, database: store.orchestration, wake: () => orchestrationRuntime.tick() });
  goals = createGoalChecklist({ database });
  executionSessionTitles = createExecutionSessionTitles({ ctx, database: store.orchestration, metadata: database });
  const taskManagement = createTaskManagement({ database, orchestration: store.orchestration, goals,
    onTaskRename: taskId => { void executionSessionTitles.syncTask(taskId); } });
  workerArchive = createWorkerArchive({ ctx, commander, orchestration: store.orchestration, database, signal: shutdown.signal,
    wake: () => orchestrationRuntime.tick() });
  ctx.provide('benchgoWorkerArchive', workerArchive);
  // Batch and single cleanup both act on the frozen worker on its owning device.
  const changeWorkerArchive = async (archived, sessionId, { requestId, ...worker }) => {
    const change = archived ? workerArchive.archiveTask : workerArchive.unarchiveTask;
    const result = await change({ taskId: worker.taskId, worker: { ...worker, sessionId }, requestId });
    if (result?.archived !== archived)
      throw Object.assign(new Error('尚未确认会话状态已更新，请重试'), { code: 'CLEANUP_UNCONFIRMED' });
  };
  store.orchestration.installArchiveRuntime({
    archive: (sessionId, target) => changeWorkerArchive(true, sessionId, target),
    unarchive: (sessionId, target) => changeWorkerArchive(false, sessionId, target),
    archivedSessionIds: () => workerArchive.archivedSessionIds(),
  });
  const desktopTasks = createDesktopTaskAccess(store.orchestration, taskManagement, orchestrationRuntime.taskProgress);
  const projectTasks = rows => taskManagement.project('task', rows).map(row => {
    const summary = store.orchestration.executionSummary(row.id);
    const current = summary?.instructionRevision === row.instructionRevision
      && summary.runId === (row.execution?.runId || 'pending') ? summary : null;
    return { ...row, currentSummary: current,
      execution: row.execution ? { ...row.execution, summary: current } : row.execution };
  });
  orchestrationRuntime.executionFacts.setTaskProjection(projectTasks);
  await orchestrationRuntime.executionFacts.ready;
  disposeFactsRemote = await installExecutionFactsRemote({ ctx, facts: orchestrationRuntime.executionFacts,
    subscribeIdentity(listener) {
      return store.documents.subscribe(({ name }) => { if (name === 'IDENTITY.md') listener(); });
    },
  });
  executionSummaries = createExecutionSummaries({ executionFacts: orchestrationRuntime.executionFacts,
    store: store.orchestration, llm: ctx.llm, sessionQuery: ctx.sessionQuery, getConfig: () => store.getConfig(),
    config: ctx.get('benchgo')?.config?.executionSummary,
    onChange: taskId => store.orchestration.recordExecutionDisplayChange({ taskId, kind: 'summary' }),
    onError: error => ctx.logger?.warn?.(`SuperAgent execution summary: ${error.code || error.name}`) });
  void executionSummaries.ready.catch(error => ctx.logger?.warn?.(`SuperAgent execution summary: ${error.code || error.name}`));
  const modelActions = createModelActionExecutor({
    ctx, database: store.orchestration,
    readPolicy: () => readAssessmentPolicy(store, ctx.workspaceRegistry),
    perform: async ({ name, args, exec }) => {
      if (name === 'assistant_pet') {
        const current = await petForThread(args.threadId);
        return args.op === 'restore' ? current.restore(args) : current.apply(args);
      }
      return store.groupProfile.documents(args, { kind: 'conversation', threadId: args.threadId, sessionId: String(exec.agent.session.id), callId: exec.callId }, exec.signal);
    },
    verify: async ({ name, args, result }) => {
      if (name === 'assistant_pet') {
        const current = await store.bots.petStore((await store.bots.forThread(args.threadId)).id).getConfig();
        if (current.revision !== result.revision || JSON.stringify(current.pet) !== JSON.stringify(result.pet)) throw new Error('Pet configuration revision could not be verified');
        return { verified: true, evidence: { kind: 'assistant-pet', revision: current.revision, appearanceHash: createHash('sha256').update(JSON.stringify(current.pet)).digest('hex') } };
      }
      if (name === 'assistant_profile' && result.document?.name) {
        const { document: current, sharedProfile } = await store.groupProfile.documents({ op: 'read', name: result.document.name },
          { kind: 'user', threadId: args.threadId });
        if (sharedProfile?.online === false || current.hash !== result.document.hash) throw new Error('Assistant document hash could not be verified');
        return { verified: true, evidence: { kind: 'assistant-document', document: current.name, hash: current.hash, revision: current.revision } };
      }
      throw new Error('Assistant document result has no readback identity');
    },
  });
  let maintenanceEnabled = true;
  const processMaintenance = createMaintenanceProcessor({ ctx, store,
    readSources: input => historySearch.maintenanceSources(input) });
  reviewWorker = createAssistantReviewWorker({
    review: store.review,
    logger: ctx.logger,
    beforeRun: async () => {
      const [policy, config] = await Promise.all([store.memory.learning(), store.getConfig()]);
      maintenanceEnabled = policy.enabled;
      store.learning.configure({ quietMs: config.maintenance.quietSeconds * 1000, periodMs: config.maintenance.intervalHours * 3600000 });
      return store.learning.scheduleDue({ enabled: maintenanceEnabled });
    },
    shouldRun: item => maintenanceEnabled && !engine?.isBusy() && store.learning.canRun(item),
    process: processMaintenance,
  });
  unsubscribeLearning = store.learning.onActivity(() => reviewWorker.interrupt());
  const maintenanceFacts = () => {
    const learning = store.learning.status(), status = reviewWorker.status();
    return { ...status, enabled: maintenanceEnabled && status.enabled,
      pending: store.review.list({ status: 'pending', limit: 100 }).length,
      quietUntil: learning.lastActivityAt ? new Date(learning.lastActivityAt + learning.quietMs).toISOString() : null };
  };
  const readWatchdogFacts = options => ({ ...orchestrationRuntime.executionFacts.evidenceSnapshot(options), maintenance: maintenanceFacts() });
  // Delivery is deliberately injected by Link/host integrations. Polling and
  // acknowledgements remain available without a transport; accepted delivery
  // is never confused with a device receipt.
  const deliveryTransport = ctx.get?.('assistantNotificationDelivery') || ctx.get?.('notificationDelivery');
  deliveryWorker = createAssistantDeliveryWorker({
    database,
    send: deliveryTransport?.send,
    targets: deliveryTransport?.targets,
    logger: ctx.logger,
  });
  deliveryWorker.start();
  const capabilities = async () => {
    const voice = await voiceAvailability(ctx.get?.('voice'), providers);
    return {
      schemaVersion: 1,
      available: {
        chat: true, sideChats: true, memory: true, documents: true, tasks: true,
        goals: true, triggers: scheduleBridge.available(), skills: !!ctx.get?.('skills'), media: true,
        summary: true, vision: !!ctx.get?.('attachments'), taskRevisions: true, evaluationDisposition: true,
        linkNotifications: true, backgroundReview: true, multiProfile: false, vectorMemory: false,
        ...voice.available,
      },
      reasons: {
        multiProfile: '设备组共用一份用户档案，各 BOT 有自己的身份', vectorMemory: '不新增向量数据库依赖',
        ...(!ctx.get?.('attachments') ? { vision: '官方图片附件服务不可用' } : {}),
        ...(!scheduleBridge.available() ? { triggers: '官方 Schedule 服务不可用' } : {}),
        ...voice.reasons,
      },
    };
  };
  const applyConnectionConfiguration = async ({ channel, botId, ops, expected, signal }) => {
    const current = store.connections.read(channel, botId);
    const next = connectionConfig(channel, applySettingsOps(current.config, ops));
    if (next.admissionMode === 'auto' || next.enabledRuleIds?.length) {
      const document = await store.documents.read('AGENTS.md');
      const defined = new Set(readAdmissionRules(document.content).map(rule => rule.id));
      const missing = next.enabledRuleIds.filter(id => !defined.has(id));
      if (missing.length) throw new Error('Undefined or empty written rule IDs: ' + missing.join(', '));
    }
    const saved = store.connections.update({}, { channel, botId, ops, expected, signal });
    await channels.restart(channel, { botId, waitForConnection: false });
    const connectionState = (await channels.status(channel, botId)).connection?.state;
    return { ...saved, application: { state: !saved.config.enabled || connectionState === 'connected' ? 'applied' : 'pending',
      ...(!saved.config.enabled ? {} : { reason: '配置已保存，实际渠道连接状态由连接服务持续核实' }) } };
  };
  if (settings) {
    unregisterSettings.push(settings.register(createAssistantSettingsAdapter(store, {
      applyConfig: ({ ops, expected, signal }) => store.updateConfig({}, { settingsOps: ops, expected, signal }),
    })));
    unregisterSettings.push(settings.register(createConnectionSettingsAdapter(store.connections, { applyConfig: applyConnectionConfiguration, listBots: store.bots.list })));
    await Promise.all(unregisterSettings.map(unregister => unregister.ready));
  }
  const management = createManagementHttp({ settings, taskManagement, profileId: store.profileId,
    readConfig: () => store.getConfig(), readConnection: store.connections.read, readLearning: () => store.memory.learning() });
  const deviceStatus = createAssistantDeviceStatus({ ctx, store });
  const deviceTools = createDeviceTools({ ctx });
  const artifacts = createAssistantArtifacts({ workspace: store.paths.workspace });
  const auxiliary = createAuxiliaryOperations({ ctx, store, artifacts, shutdown: shutdown.signal });
  const setupTools = createRouterTools({ ctx, commander, store, database, shutdown, historySearch, readLedger, goals, orchestrationRuntime, settings, projectSchedules, pet, petForThread, desktopDelegation,
    taskChanges, desktopTasks, taskControl, taskManagement, modelActions, capabilities, deviceStatus, auxiliary, deviceTools,
    get engine() { return engine; } });
  engine = await createAssistantEngine({ ctx, store, setupTools, scheduleBridge,
    resumeExecutionSession: input => orchestrationRuntime.resumeExecutionSession(input),
    readWatchdogFacts,
    onSourceMessage: input => channelSessions.onSourceMessage(input),
    onTaskReply: async input => {
      if (!['result', 'state'].includes(input.signal.kind)) return;
      const { signal } = input;
      if (signal.source.channel === 'desktop' && signal.kind === 'result') {
        const confirmed = store.orchestration.confirmResultReply(input);
        if (!confirmed && store.orchestration.resultNotification(signal.taskId, signal.eventKey)) throw new Error('Public Router reply confirmation unavailable');
        return confirmed || { status: 'suppressed', reason: 'task-superseded' };
      }
      else if (signal.source.channel !== 'desktop') return store.orchestration.enqueueRouterReply(input);
    },
    onClearMain: () => database.clearMainChatNotifications() });
  const watchdogTarget = ctx.get('benchgo')?.config?.watchdogTarget;
  if (watchdogTarget?.enabled === true) {
    try {
      const token = await readWatchdogToken(watchdogTarget.tokenFile);
      disposeWatchdogRoute = installWatchdogObservationRoute({ ctx,
        config: { targetId: watchdogTarget.targetId, token },
        readFacts: () => readWatchdogFacts({ limit: 1000 }),
        acceptSignal: (signal, principal) => engine.notifyWatchdogSignal(signal, principal) });
    } catch (error) {
      ctx.logger?.warn?.(`SuperAgent watchdog unavailable: ${error.code || error.name}`);
    }
  }
  const receiveOwnerMessage = createWorkbenchChannelIngress({ store,
    readPolicy: threadId => readAssessmentPolicy(store, ctx.workspaceRegistry, threadId), wake: () => { void orchestrationRuntime.tick(); } });
  channelSessions = createChannelSessionHost({ ctx, store, engine,
    receiveOwnerMessage });
  // Channel login can wait on remote networks. Drain it during channel disposal.
  await channels.start({ waitForConnection: false });
  unregisterExternalActions = registerChannelExternalActions(externalRegistry, {
    channelIds, getAdapter: channels.get, readTrigger: id => store.orchestration.getTrigger(id),
    getCapabilities: id => channelDefinition(id).capabilities,
  });
  orchestrationRuntime.start();
  assessmentTimer = setInterval(assessIntake, 1000);
  assessmentTimer.unref?.();
  assessIntake();
  ctx.inject(['typertGateway'], scope => {
    scope.effect(() => registerNativePromptIngress(scope, engine));
  });
  routerWatchdog = createRouterWatchdog({ engine, onError: error => ctx.logger?.warn?.(`Router recovery: ${error.message}`) });
  void routerWatchdog.tick().catch(error => {
    if (!shutdown.signal.aborted) ctx.logger?.warn?.(`Router recovery: ${error.message}`);
  });
  routerWatchdog.start();
  void scheduleBridge.start().catch(error => {
    if (!shutdown.signal.aborted) ctx.logger?.warn?.(`SuperAgent Schedule: ${error.message}`);
  });
  shutdown.signal.throwIfAborted();
  // Maintenance may call a model; its first bounded tick shares the worker's
  // existing cancellation/cleanup without holding routes behind that request.
  void reviewWorker.tick();
  reviewWorker.start();
  const retryBotConsultations = () => engine.retryBotConsultations().catch(error => ctx.logger?.warn?.(`BOT consultation: ${error.code || error.name}`));
  void retryBotConsultations();
  watchdogRetryTimer = setInterval(() => {
    engine.retryTaskReplies().catch(error => ctx.logger?.warn?.(`SuperAgent supervision signal: ${error.code || error.name}`));
    void retryBotConsultations();
  }, 30_000);
  watchdogRetryTimer.unref?.();
  const integrationTitles = createIntegrationConversationTitles({ store, engine, llm: ctx.llm, signal: shutdown.signal });
  const state = async ({ integrationTitles: withTitles, signal } = {}) => {
    const config = await store.getConfig(), snapshot = await store.getState();
    const [media, profile, memory] = await Promise.all([voiceMedia.availability(), store.getProfile(signal), store.groupProfile.listMemories(signal)]);
    return { config, petExpression: pet.event(), media, profile, memories: memory.memories,
      ...(memory.sharedProfile ? { memorySharedProfile: memory.sharedProfile } : {}), state: { ...snapshot,
        ...(withTitles ? { threads: integrationTitles.project(snapshot.threads, config) } : {}),
        notifications: database.notifications().events } };
  };
  const systemFiles = createAssistantSystemFiles({ directory: store.paths.directory, desktop: () => ctx.get?.('sessionController') });
  const readSessionHeader = async (id, signal) => {
    const live = ctx.sessions.get(id);
    if (live) return live.header;
    const saved = await ctx.sessionPersistence.stat(id, { signal });
    return ctx.sessions.get(id)?.header ?? saved?.header;
  };
  const sessionOwnership = (sessionId, signal = shutdown.signal) => readSessionOwnership({
    store, sessionId, signal, readHeader: readSessionHeader,
  });
  const groupTaskDirectory = createGroupTaskDirectory();
  const groupTasks = input => readGroupTasks({ database: store.orchestration, taskManagement,
    readTask: taskId => projectTasks(orchestrationRuntime.state({ taskId }))[0],
    async readConversation(task, cursor) {
      const sessionId = task.mandate?.source?.sessionId;
      if (!sessionId) throw Object.assign(new Error('原工单没有关联的对话会话'), { status: 404 });
      return { taskId: task.id, ...await historySearch.history({ sessionId, cursor }, { signal: shutdown.signal }) };
    },
  }, input);
  const dispatch = createAssistantDispatch({ ctx, store, shutdown, historySearch, readLedger, channelCredentials, database, goals, engine, channels, personalChannelSources, orchestrationRuntime,
    executionSummaries, projectSchedules, pet, petForThread, evaluations, taskChanges, taskManagement, projectTasks, capabilities, management, state,
    artifacts, auxiliary, systemFiles, skillProvider, workerArchive, sessionOwnership, groupTaskDirectory });
  const groupBotOperation = (query, origin) => query?.op === 'connection'
    ? groupBotConnection({ store, dispatch }, query, origin) : engine.groupBotOperation(query, origin);
  const groupTaskControls = new Map([['pause', 'taskPause'], ['resume', 'taskResume'], ['stop', 'taskStop']]);
  const controlGroupTask = async ({ taskId, command, change } = {}) => {
    const action = groupTaskControls.get(command);
    if ((!action && command !== 'change') || typeof taskId !== 'string' || !taskId) throw new Error('无效的组内工单控制');
    const task = store.orchestration.getTask(taskId);
    if (!task)
      throw Object.assign(new Error('原工单不存在'), { code: 'TASK_NOT_FOUND', status: 404 });
    if (command === 'change') {
      const { operation, expectedInstructionRevision, target, acceptance, reason, requestId } = change || {};
      const threadId = task.mandate?.source?.threadId || 'main';
      return dispatch({ action: 'taskChange', id: taskId, threadId, operation, expectedInstructionRevision, target, acceptance, reason, requestId });
    }
    return dispatch({ action, taskId });
  };
  ctx.effect(() => registerAssistantFetchRoute({ connection: ctx.connection, dispatch }));
  mountIntegrationApi(ctx, () => !shutdown.signal.aborted && store.connections.read('api').config.enabled);
  for (const [name, handler] of Object.entries(voiceMedia.handlers)) {
    ctx.effect(() => ctx.connection.fetch.register({ path: `/api/commander/assistant/voice/${name}`, methods: [name === 'worklet' ? 'GET' : 'POST'], requestBody: name === 'worklet' ? 'buffered' : 'streaming', async fetch(request) {
      try {
        assertSameOrigin(request);
        const voice = ctx.get?.('voice'), key = name === 'speech' ? 'readAloud' : name === 'transcribe' ? 'voiceInput' : null;
        const availability = await voiceAvailability(voice, providers);
        if (!voice || (key && !availability.available[key])) return Response.json({ error: availability.reasons[key] || 'Voice 服务已停用', code: 'VOICE_UNAVAILABLE' }, { status: 503 });
        return handler(request);
      } catch (error) { return Response.json({ error: error.message }, { status: error.status || 400 }); }
    } }));
  }
  ctx.effect(() => ctx.connection.fetch.register({ path: '/api/commander/assistant/pet-asset', methods: ['GET'], requestBody: 'buffered', async fetch(request) {
    const { searchParams } = new URL(request.url);
    const botId = searchParams.get('botId'), assetId = searchParams.get('id');
    const { bots } = await store.getState();
    const owner = botId ? bots.find(bot => bot.id === botId) : bots.find(bot => bot.pet && petAssetIds(bot.pet).includes(assetId));
    if (botId && !owner) return new Response('资源不可用', { status: 404 });
    return (owner ? petForBot(owner.id) : pet).fetchAsset(request);
  } }));
  ctx.effect(() => ctx.connection.fetch.register({ path: '/api/commander/assistant/artifact', methods: ['GET'], requestBody: 'buffered', fetch: request => artifacts.fetch(request) }));
  ctx.effect(() => ctx.connection.fetch.register({ path: '/api/commander/assistant/system-file', methods: ['GET'], requestBody: 'buffered', fetch: request => systemFiles.fetch(request) }));
  return { store, engine, database, dispatch, dispose, readGroupTasks: groupTasks, controlGroupTask,
    matchesLocalExecutionSession({ taskId, runId, sessionId, native }) {
      if (typeof taskId !== 'string' || typeof runId !== 'string' || typeof sessionId !== 'string') return false;
      const task = store.orchestration.getTask(taskId);
      if (!task || taskManagement.project('task', [task])[0]?.taskMeta.deleted) return false;
      const execution = executionSessionProjection(store.orchestration, taskId);
      return execution?.available === true && !execution.remote && execution.runId === runId
        && execution.sessionId === sessionId && (execution.nativeWorker === true) === (native === true);
    },
    groupBotOperation, groupProfileOperation: store.groupProfile.local,
    readSessionRole: async sessionId => (await sessionOwnership(sessionId)).role,
    async readWorkerModels() {
      const { workerHarness, workerModels } = await store.getConfig();
      return { harness: workerHarness, models: workerModels.map(({ providerId, modelId, options }) => ({
        providerId, modelId, ...(options && Object.keys(options).length ? { params: options } : {}),
      })) };
    },
    sidebarPrivateSessionIds: async () => sidebarPrivateSessionIds(await store.getState(), store.orchestration) };
  } catch (error) {
    try { await dispose(); }
    catch (closeError) { throw new AggregateError([error, closeError], 'SuperAgent 初始化及清理失败'); }
    throw error;
  }
}

