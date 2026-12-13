import { replyNotificationOption } from './notification-option.mjs';
import { reactionScope, setMessageReaction } from './message-reaction.mjs';
import { executionSessionProjection, readNativeWorkerSession, superagentSessionInventory } from './execution-session.mjs';
import { resolveApprovalOrigins } from './execution-approval-origin.mjs';
import { channelDefinition } from './channel-catalog.mjs';
import { readAssessmentPolicy } from './assessment-policy.mjs';
import { taskStopped } from './task-lifecycle.mjs';
import { resolveReplyFileSource } from './reply-file-source.mjs';
import { managementOwner } from './management-http.mjs';
import { createGroupBotDirectory, isGroupBotConnectionAction } from './group-bot-directory.mjs';

const groupCommunications = {
  groupBotCommunications: 'communications', openBotChannel: 'openChannel',
  groupBotChannelHistory: 'channelHistory', groupBotChannelSend: 'channelSend',
};
const groupThreadOperations = new Map([['list', 'sideThreads'], ['create', 'createSide'], ['open', 'openSide'], ['archive', 'archiveSide']]);

/** The owner-facing HTTP action table behind POST /api/commander/assistant. */
export function createAssistantDispatch(runtime) {
  const { ctx, store, shutdown, historySearch, readLedger, channelCredentials, database, goals, engine, channels, orchestrationRuntime,
    executionSummaries, projectSchedules, pet, petForThread, evaluations, taskChanges, taskManagement, projectTasks, capabilities, management, state, personalChannelSources,
    artifacts, auxiliary, systemFiles, skillProvider, workerArchive, sessionOwnership, groupTaskDirectory } = runtime;
  const groupBots = engine?.groupBots ?? createGroupBotDirectory({ engine, link: () => ctx?.get?.('benchgoLink') });
  return async function dispatch(input, peer, { signal } = {}) {
    if (shutdown.signal.aborted) throw Object.assign(new Error('SuperAgent 已停用'), { status: 503, code: 'ASSISTANT_UNAVAILABLE' });
    const queryOptions = { signal: AbortSignal.any([shutdown.signal, signal].filter(Boolean)) };
    queryOptions.signal.throwIfAborted();
    const threadId = input.threadId ?? 'main';
    const currentPet = () => petForThread?.(threadId) ?? pet;
    async function connectionBot() {
      if (input.botId === undefined && input.threadId === undefined) return store.bots.defaultId;
      const bot = input.threadId === undefined
        ? (await store.getState()).bots.find(item => item.id === input.botId)
        : await store.bots.forThread(threadId);
      if (!bot || input.botId !== undefined && input.botId !== bot.id) throw Object.assign(new Error('BOT 不在当前设备'), { status: 404 });
      return bot.id;
    }
    switch (input.action) {
      case 'groupBotThreads': {
        managementOwner(peer);
        const op = groupThreadOperations.get(input.operation);
        if (!op) throw Object.assign(new Error('未知 BOT 旁聊操作'), { status: 422 });
        return groupBots.operate({ ...input, op }, queryOptions.signal);
      }
      case 'groupBotCommunications':
      case 'openBotChannel':
      case 'groupBotChannelHistory':
      case 'groupBotChannelSend': {
        managementOwner(peer);
        return groupBots.operate({ ...input, op: groupCommunications[input.action] }, queryOptions.signal);
      }
      case 'groupBotConnection': {
        managementOwner(peer);
        if (!isGroupBotConnectionAction(input.connection?.action)) throw new Error('未知 BOT 渠道操作');
        return groupBots.operate({ ...input, op: 'connection' }, queryOptions.signal);
      }
      case 'state': return state({ integrationTitles: input.integrationTitles === true, signal: queryOptions.signal });
      case 'listBots': return (await groupBots.list(queryOptions.signal)).bots;
      case 'groupBots': return groupBots.list(queryOptions.signal);
      case 'createBot': return groupBots.create({ name: input.name });
      case 'pinBot': return groupBots.operate({ ...input, op: 'pin' }, queryOptions.signal);
      case 'openBot': return groupBots.operate({ ...input, op: 'open' }, queryOptions.signal);
      case 'botDocument': {
        managementOwner(peer);
        return groupBots.operate({ ...input, op: 'document' }, queryOptions.signal);
      }
      case 'botModelCatalog':
      case 'setBotModel': {
        managementOwner(peer);
        return groupBots.operate({ ...input, op: input.action === 'setBotModel' ? 'setModel' : 'modelCatalog' }, queryOptions.signal);
      }
      case 'groupBotHistory':
      case 'groupBotSend': {
        managementOwner(peer);
        return groupBots.operate({ ...input, op: input.action === 'groupBotHistory' ? 'history' : 'send' }, queryOptions.signal);
      }
      case 'workerArchiveInfo': {
        managementOwner(peer);
        return { worker: workerArchive.describe(input.sessionId, input.device) };
      }
      case 'taskArchiveInfo': {
        managementOwner(peer);
        return { worker: workerArchive.describeTask(input.taskId) };
      }
      case 'archiveWorkerTask': {
        return management.archiveWorkerTask(input, peer, workerArchive);
      }
      case 'sessionRole': return sessionOwnership(input.sessionId, queryOptions.signal);
      case 'approvalOrigins': return resolveApprovalOrigins({ store, engine, input, peer,
        readPolicy: id => readAssessmentPolicy(store, ctx.workspaceRegistry, id) });
      case 'executionSessions': {
        const [snapshot, records] = await Promise.all([store.getState(), ctx.sessionQuery.listSessions(queryOptions.signal)]);
        queryOptions.signal.throwIfAborted();
        return { sessions: superagentSessionInventory({ state: snapshot, database: store.orchestration, records, taskId: input.taskId }).sessions };
      }
      case 'replyFileSource': {
        if (![input.sessionId, input.requestId].every(value => typeof value === 'string' && value.trim()
          && value.length <= 512 && !/[\u0000-\u001f\u007f]/.test(value))) throw new Error('文件所属消息无效，请刷新聊天后重试。');
        const snapshot = await store.getState();
        const current = threadId === 'main' ? snapshot.mainSessionId : snapshot.threads?.find(row => row.id === threadId)?.sessionId;
        if (!current || ![current, ...(snapshot.sessionLineage?.[threadId] || [])].includes(input.sessionId))
          throw new Error('文件不属于当前聊天，请返回原会话打开。');
        const request = snapshot.requests?.find(row => row.threadId === threadId && row.sessionId === input.sessionId && row.messageId === input.requestId);
        let source = request?.message?.id === input.requestId ? request.message.source : undefined;
        if (!source) {
          const live = ctx.sessions?.get(input.sessionId);
          const events = live ? live.snapshotEvents() : (await ctx.sessionQuery.readSession(input.sessionId)).events;
          source = events.find(row => row.type === 'user/message' && row.data?.id === input.requestId)?.data.source;
        }
        queryOptions.signal.throwIfAborted();
        return resolveReplyFileSource({ database: store.orchestration, state: snapshot, threadId,
          sessionId: input.sessionId, requestId: input.requestId, requestSource: source, resultIndex: input.resultIndex });
      }
      case 'petCatalog': return (await currentPet()).catalog();
      case 'petUpload': return (await currentPet()).upload(input);
      case 'petUploadPackage': return (await currentPet()).uploadPackage(input);
      case 'petExportPackage': managementOwner(peer); return (await currentPet()).exportPackage();
      case 'petPreview': return (await currentPet()).preview(input);
      case 'petApply': return (await currentPet()).apply(input);
      case 'petRestore': return (await currentPet()).restore(input);
      case 'petDiscard': return (await currentPet()).discard(input);
      case 'petExpress': return (await currentPet()).express(input);
      case 'connections': return store.connections.read(input.channel, await connectionBot());
      case 'connectionCatalog': {
        const botId = await connectionBot(), catalog = await channels.catalog(botId);
        const channel = catalog.channels.find(item => item.id === 'feishu'), status = channel?.status;
        if (status?.enabled && !status.error && status.connection?.state === 'connected'
          && (status.connection.authenticated === true || status.authentication === 'verified')) {
          const row = store.connections.read('feishu', botId);
          const threads = (await store.getState()).threads.filter(thread => (thread.botId || store.bots.defaultId) === botId);
          channel.sourceNames = await channels.get('feishu', row.connectionId)?.sourceNames(threads);
        }
        if (peer?.principal?.kind === 'owner') for (const item of catalog.channels) {
          if (!item.capabilities?.personalScope || !item.status?.enabled) continue;
          const row = store.connections.read(item.id, botId);
          item.recentSources = personalChannelSources?.list(row.connectionId, row.revision) || [];
        }
        return catalog;
      }
      case 'connectionStatus': return channels.status(input.channel || 'feishu', await connectionBot());
      case 'connectionVerify': {
        const botId = await connectionBot(), channel = input.channel || 'feishu', current = store.connections.read(channel, botId);
        const adapter = await channels.ready(channel, botId);
        if (!adapter?.verify) throw new Error('此渠道不支持认证验证');
        const status = await adapter.verify();
        if (store.connections.read(channel, botId).revision !== current.revision) throw Object.assign(new Error('链接配置已更新，请重新验证'), { code: 'REVISION_CONFLICT' });
        if (channel !== 'feishu') return { ...current, status };
        const saved = current.config.botOpenId === status.botOpenId ? current : store.connections.update({ botOpenId: status.botOpenId }, { channel, botId, revision: current.revision });
        if (saved !== current || saved.config.enabled && ['stopped', 'failed', 'error'].includes(status.connection?.state)) {
          await channels.restart(channel, { botId, waitForConnection: false });
        }
        const latest = await channels.status(channel, botId);
        return { ...saved, status: { ...latest, authentication: status.authentication, botOpenId: status.botOpenId, botName: status.botName } };
      }
      case 'connectionConfigure': return management.patchConnection({ ...input, botId: await connectionBot() }, peer);
      case 'connectionCredential': {
        const channel = input.channel || 'feishu';
        store.connections.read(channel, await connectionBot());
        if (!channelDefinition(channel).fields.some(field => field.key === input.field && field.key.endsWith('Ref'))) throw new Error('未知渠道凭据字段');
        return channelCredentials.save({ channel, field: input.field, secret: input.secret });
      }
      case 'connectionAction': {
        const principal = peer?.principal?.kind === 'owner'
          ? { ...peer.principal, id: 'desktop-owner' } : peer?.principal;
        const botId = await connectionBot(), channel = input.channel;
        const adapter = await channels.ready(channel, botId);
        if (channel === 'feishu') {
          if (input.operation === 'listChats') return adapter?.listChats({ pageToken: input.pageToken });
          throw new Error('飞书不支持此操作');
        }
        if (!adapter) throw new Error('链接渠道不可用');
        if (typeof adapter.action === 'function') return adapter.action({ ...input, ownerAuthenticated: principal?.kind === 'owner' }, { principal });
        if (typeof adapter.operation === 'function') return adapter.operation(input, { principal });
        throw new Error('此链接不支持该操作');
      }
      case 'capabilities': return capabilities();
      case 'tasks': return { tasks: projectTasks(orchestrationRuntime.state({ newestFirst: true, archived: input.archived, taskId: input.taskId, limit: input.limit, offset: input.offset })) };
      case 'groupTasks': {
        managementOwner(peer);
        return groupTaskDirectory.list(ctx.get?.('benchgoLink')?.taskScope?.(), queryOptions.signal);
      }
      case 'groupTaskDetail': {
        managementOwner(peer);
        return groupTaskDirectory.detail(ctx.get?.('benchgoLink')?.taskScope?.(), input, queryOptions.signal);
      }
      case 'groupTaskConversation': {
        managementOwner(peer);
        return groupTaskDirectory.conversation(ctx.get?.('benchgoLink')?.taskScope?.(), input, queryOptions.signal);
      }
      case 'groupTaskControl': {
        managementOwner(peer);
        const link = ctx.get?.('benchgoLink');
        if (!link?.controlGroupTask) throw Object.assign(new Error('设备组工单服务尚不可用'), { status: 503 });
        return link.controlGroupTask(input.hostId, { taskId: input.taskId, command: input.command, change: input.change }, queryOptions.signal);
      }
      case 'executionSummaryActivity': return { config: executionSummaries.config,
        ...store.orchestration.auxiliaryActivities({ taskId: input.taskId, after: input.after, limit: input.limit }) };
      case 'taskUpdate': return taskManagement.update(input);
      case 'taskCleanupPreview':
      case 'taskCleanupCommit':
      case 'taskCleanupRestorePreview':
      case 'taskCleanupRestore':
      case 'taskCleanupHistory': return management.cleanup(input, peer);
      case 'settingsCatalog':
      case 'settingsRead':
      case 'settingsPrepare':
      case 'settingsCommit':
      case 'settingsHistory':
      case 'settingsRollback': return management.dispatch(input, peer);
      case 'connectionReplies': return { replies: store.orchestration.directReplies({ channel: input.channel, threadId: input.threadId, limit: 100 })
        .map(({ id, triggerId, threadId, kind, text, state, attempts, lastError, receipt }) => ({ id, triggerId, threadId, kind, text, state, attempts, lastError, receipt })) };
      case 'directReplyReconcile':
      case 'outboxReconcile': {
        if (peer?.principal?.kind !== 'owner') throw Object.assign(new Error('投递核实需要已认证的主人身份'), { status: 403, code: 'OWNER_REQUIRED' });
        const reconcile = input.action === 'directReplyReconcile' ? store.orchestration.reconcileDirectReply : store.orchestration.reconcileOutbox;
        return reconcile(input.id, { attempts: input.attempts, outcome: input.outcome,
          evidence: input.evidence, receipt: input.receipt });
      }
      case 'evaluations': {
        const result = evaluations.list({ after: input.after, limit: input.limit });
        return { ...result, candidates: taskManagement.project('evaluation', result.candidates) };
      }
      case 'evaluationHistory': return evaluations.history(input.candidateId);
      case 'evaluationDispose': return evaluations.dispose({ ...input, action: input.disposition }, { kind: 'human', actorId: peer?.principal?.deviceId ? `device:${peer.principal.deviceId}` : 'desktop-owner' });
      case 'taskStop': return store.orchestration.cancelTask(input.taskId);
      case 'taskPause': return store.orchestration.pauseTask(input.taskId);
      case 'taskResume': {
        const task = store.orchestration.getTask(input.taskId);
        if (!task) throw new Error('任务不存在');
        if (!task.executionControl?.paused && !task.executionControl?.pauseRequested) {
          const pending = orchestrationRuntime.state({ taskId: task.id })[0]?.execution?.uncertainty;
          if (pending) return orchestrationRuntime.manageExecution({ taskId: task.id, assignmentId: pending.assignmentId,
            fence: pending.fence, instructionRevision: pending.instructionRevision, operation: 'resume' });
        }
        return store.orchestration.resumeTask(task.id);
      }
      case 'taskAnswer': return store.orchestration.answerDesktopAttention(input);
      case 'nativeWorkerSession': return readNativeWorkerSession({ ctx, database, taskId: input.taskId, sessionId: input.sessionId, after: input.after, signal: queryOptions.signal });
      case 'taskChange': {
        const original = JSON.stringify(input), ownerAgent = await engine.ensureSession({ threadId });
        return taskChanges.submitForm(JSON.parse(original), { ownerAgent, threadId, original });
      }
      case 'summarize': return auxiliary.summarize({ threadId, text: input.text });
      case 'analyzeImage': return auxiliary.analyzeImage({ threadId, file: input.file, question: input.question });
      case 'ensure': return { sessionId: (await engine.ensureSession({ threadId })).id };
      case 'requestState': return engine.requestState(threadId);
      case 'history': {
        await projectSchedules();
        const history = await engine.history(threadId, { before: input.before, limit: input.limit });
        const notifications = database.chatNotifications(threadId, { after: input.afterSeq || 0, limit: input.notificationLimit || 100 }).events.map(event => {
          if (!['task.attention', 'task.result'].includes(event.type) || !event.taskId) return event;
          const task = store.orchestration.getTask(event.taskId);
          if (!task || task.mandate.source?.channel !== 'desktop' || (task.mandate.source.threadId || 'main') !== threadId) return event;
          const result = store.orchestration.results(task.id).findLast(item => item.version === task.resultVersion
            && (item.instructionRevision ?? 1) === task.instructionRevision);
          const currentResult = result ? { version: result.version, instructionRevision: result.instructionRevision ?? 1,
            outcome: result.outcome } : null;
          const attentions = store.orchestration.attentions(task.id).map(item => ({ ...item,
            instructionRevision: item.instructionRevision ?? store.orchestration.getAssignment(item.assignmentId)?.instructionRevision ?? 1 }));
          const currentAttention = task.status !== 'completed' && !taskStopped(task) ? attentions.find(item => item.state === 'waiting'
            && !item.answerTriggerId && item.instructionRevision === task.instructionRevision) || null : null;
          const current = { ...event, taskStatus: task.status, executionSession: executionSessionProjection(store.orchestration, task.id), currentInstructionRevision: task.instructionRevision,
            currentResultVersion: task.resultVersion,
            currentResult, currentAttention, currentPauseReason: task.pauseReason || null, currentExecutionControl: task.executionControl,
            currentContinuationWait: task.continuationWait || null };
          if (event.type !== 'task.attention' || !event.attentionId) return current;
          const attention = attentions.find(item => item.id === event.attentionId);
          if (!attention) return current;
          return { ...current, attention };
        });
        const scope = reactionScope(threadId, history.sessionId);
        return { ...history, reactions: database.messageReactions(scope), assistantReactions: database.assistantReactions(scope), notifications };
      }
      case 'messageReaction': return setMessageReaction({ engine, database }, { threadId, messageKey: input.messageKey, emoji: input.emoji });
      case 'send': return engine.send({ threadId, text: input.text, requestId: input.requestId, replyContext: input.replyContext });
      case 'cancel': return engine.cancel(threadId);
      case 'resetMain': {
        if (threadId !== 'main') throw new Error('仅支持清理主聊天');
        return engine.resetMain();
      }
      case 'resetThread': return engine.resetThread(threadId);
      case 'createThread': return engine.createThread({ title: input.title, parentThreadId: threadId });
      case 'renameThread': return engine.updateThread(threadId, { title: input.title });
      case 'archiveThread': return engine.updateThread(threadId, { archived: input.archived ?? true }, { stopActivity: input.stopActivity === true });
      case 'archiveIntegrationThreads': return engine.archiveIntegrationThreads(input.threadIds, input.archived);
      case 'pinThread': return engine.updateThread(threadId, { pinned: input.pinned ?? true });
      case 'deleteThread': return engine.deleteThread(threadId);
      case 'deleteArchivedThreads': return engine.deleteArchivedThreads();
      case 'bringToMain': {
        const bot = await store.bots.forThread(threadId);
        if (threadId === bot.threadId || typeof input.text !== 'string' || !input.text.trim()) throw new Error('请选择旁聊并填写摘要');
        const thread = (await store.getState()).threads.find(row => row.id === threadId);
        if (!thread) throw new Error('旁聊不存在');
        return engine.send({ threadId: bot.threadId, text: `旁聊摘要（来源：${thread.title}，${threadId}）：\n${input.text}`, requestId: input.requestId });
      }
      case 'config': return management.patchAssistant(input, peer);
      case 'profileInfo': return store.profileInfo();
      case 'profileExport': return store.profileExport();
      case 'profileImport': return store.profileImport(input.bundle, { apply: input.apply === true, overwrite: input.overwrite === true, includeMemories: input.includeMemories !== false });
      case 'profileDocuments': return store.groupProfile.documents(input, { kind: 'user', threadId }, queryOptions.signal);
      case 'memorySearch': return store.groupProfile.searchMemories(input, queryOptions.signal);
      case 'sessionSearch': return historySearch.search(input, queryOptions);
      case 'sessionHistory': return historySearch.history(input, queryOptions);
      case 'sessionList': return historySearch.sessions(input, queryOptions);
      case 'ledgerRead': return readLedger(input, queryOptions);
      case 'ownedSkills': return { available: !!skillProvider, skills: store.ownedSkills.list() };
      case 'ownedSkillAudit': return { events: store.ownedSkills.audit(input.id) };
      case 'ownedSkillApprove':
        if (!skillProvider) throw new Error('当前未启用官方技能服务，无法启用技能');
        return store.ownedSkills.approve(input.id, { revision: input.revision });
      case 'ownedSkillReject': return store.ownedSkills.reject(input.id, { revision: input.revision });
      case 'ownedSkillPin': return store.ownedSkills.pin(input.id, { revision: input.revision, pinned: input.pinned });
      case 'ownedSkillRestore':
        if (!skillProvider) throw new Error('当前未启用官方技能服务，无法恢复技能');
        return store.ownedSkills.restore(input.id, { revision: input.revision, snapshotSeq: input.snapshotSeq });
      case 'memoryForget':
      case 'memoryDelete': return store.groupProfile.forgetMemory(input.id, { revision: input.revision }, { kind: 'user', threadId }, queryOptions.signal);
      case 'memoryLearning': return input.patch ? management.patchLearning(input, peer) : store.groupProfile.learning(queryOptions.signal);
      case 'review': {
        if (input.op === 'enqueue') {
          if (input.kind !== 'learning') throw new Error('未知后台整理任务');
          return store.review.enqueue({ kind: 'learning', payload: { task: 'memory-upkeep', trigger: 'explicit' } });
        }
        return input.op === 'budget' ? store.review.budget() : store.review.list(input);
      }
      case 'reviewClaim': return store.review.claim(input);
      case 'reviewComplete': return store.review.complete(input.id, input);
      case 'reviewFail': return store.review.fail(input.id, input);
      case 'memorySave': return store.saveMemory({ ...input.memory, source: { ...(input.memory?.source ?? { kind: 'user' }), threadId } }, { revision: input.revision }, queryOptions.signal);
      case 'artifacts': {
        return artifacts.list({ after: input.after, limit: input.limit, category: input.category });
      }
      case 'artifactDelete': return artifacts.manage({ ...input, op: 'delete' });
      case 'artifactRename': return artifacts.manage({ ...input, op: 'rename' });
      case 'artifactCopy': return artifacts.manage({ ...input, op: 'copy' });
      case 'systemFiles': {
        if (input.op === 'openDirectory') return systemFiles.openDirectory({ path: input.path, signal: shutdown.signal });
        if (input.op === 'read') return systemFiles.read({ path: input.path });
        if (input.op && input.op !== 'list') throw new Error('不支持的系统文件操作');
        return systemFiles.list({ path: input.path });
      }
      case 'catalog': {
        const catalog = await engine.catalog();
        return { projects: ctx.workspaceRegistry.list().map(project => ({ id: String(project.id), title: project.title, path: project.path })), providers: catalog.map(({ models, ...provider }) => provider), models: catalog.flatMap(provider => provider.models.map(model => ({ ...model, provider: provider.id }))) };
      }
      case 'notifications':
      case 'notificationSync': {
        await projectSchedules();
        return database.notifications({ after: input.afterSeq || 0, limit: input.limit || 100, threadId, unread: input.unread === true });
      }
      case 'notificationOption': return replyNotificationOption({ database, orchestration: store.orchestration, engine }, { eventId: input.eventId, threadId, text: input.text });
      case 'notificationRead': return database.markRead(input.eventIds || []);
      case 'notificationAck': {
        const deviceId = peer?.principal?.deviceId;
        if (!deviceId) throw new Error('设备身份不可用，请通过已配对 Link 调用');
        return database.ackDeliveries(input.eventIds || [], deviceId);
      }
      case 'notificationDelivered': {
        const deviceId = peer?.principal?.deviceId;
        if (!deviceId) throw new Error('设备身份不可用，请通过已配对 Link 调用');
        const ids = Array.isArray(input.eventIds) ? input.eventIds : [];
        for (const eventId of ids) {
          const targets = database.deliveryTargets(eventId);
          if (!targets.some(row => row.deviceId === deviceId)) database.registerDeliveryTargets(eventId, [deviceId]);
          database.deliveryTargetAttempt(eventId, deviceId, { delivered: true });
        }
        return { eventIds: ids, deviceId, delivered: true };
      }
      case 'goalCreate': {
        const submitted = input.goal || input;
        if (typeof submitted.requestId !== 'string' || !submitted.requestId.trim() || submitted.requestId.length > 200) throw new Error('新建目标需要稳定 requestId');
        return goals.createGoal({ ...submitted, ownerSessionId: null, threadId, requestId: JSON.stringify(['goal-checklist', submitted.requestId]) });
      }
      case 'goalList': return { goals: taskManagement.project('goal', goals.goals()) };
      case 'goalGet': return goals.getGoal(input.id);
      case 'goalUpdate': return goals.updateGoal(input.id, input.patch || {}, { rowVersion: input.rowVersion });
      case 'compact': return engine.compact(threadId);
      default: throw new Error('未知总助手操作');
    }
  };
}
