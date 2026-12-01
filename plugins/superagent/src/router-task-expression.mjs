import { projectChatMessages } from './chat-publication.mjs';
import { approvalReminderSignal, currentApprovalReminderSignal } from './approval-reminder.mjs';
import { taskReplyMessageSource } from './message-inbox.mjs';
import { currentTaskReplySignal, taskReplyInstruction, taskReplySignal, taskReplySource } from './task-reply.mjs';
import { channelSessionKey } from './channel-policy.mjs';
import { readAssessmentPolicy, validateTaskMandate } from './assessment-policy.mjs';
import { watchdogRouterSignal, inspectWatchdogRouterSignal, watchdogNoticeCurrent } from './watchdog-router-signal.mjs';
import { hostReplyPublicationOf, isHostReplyRequest, isTaskResultReplyRequest } from '../../base/shared/public-chat-record.mjs';

/** Admit task facts into the existing Router inbox; replies use ordinary conversation history. */
export function createTaskExpression(runtime) {
  const { ctx, store, now, thread, taskOwnerScope, replaySessionIds, updateState, ensureSourceThread, readWatchdogFacts, assertOpen, isStopped } = runtime;
  const replyContext = threadId => Promise.all([
      store.getState(), readAssessmentPolicy(store, ctx.workspaceRegistry, threadId), taskOwnerScope(threadId), thread(threadId),
  ]);
  async function mayReplyToTask(threadId, messageId, context) {
    const [state, policy, ownerScope, currentThread] = context ?? await replyContext(threadId);
    const request = (state.requests || []).find(row => row.messageId === messageId && row.threadId === threadId);
    if (!request?.taskReply || request.suppressed || request.status === 'cancelled' || currentThread.archived) return false;
    if (request.taskReply.kind === 'watchdog') {
      if (!watchdogNoticeCurrent(request.taskReply, state.requests || [])) return false;
      const inspection = await inspectWatchdog(request.taskReply);
      if (!inspection.valid) return false;
      const signal = request.taskReply;
      if (!signal.observation.execution) return threadId === 'main' && !currentThread.sourceKey;
      const task = store.orchestration.getTask(signal.taskId);
      if (!validateTaskMandate(task.mandate, { policy })) return false;
      return signal.source.channel === 'desktop' ? !currentThread.sourceKey
        && ownerScope.sessionIds.includes(signal.source.sessionId) && (signal.source.threadId || 'main') === threadId
        : threadId === 'main' && !currentThread.sourceKey;
    }
    const signal = request.taskReply.kind === 'approval'
      ? await currentApprovalReminderSignal({ database: store.orchestration, signal: request.taskReply,
        readSession: id => ctx.sessionQuery.readSession(id), now: now() })
      : currentTaskReplySignal(store.orchestration, request.taskReply);
    const task = signal && store.orchestration.getTask(signal.taskId);
    // Reporting an already saved result is not a new execution authorization.
    if (!task || signal.kind !== 'result' && !validateTaskMandate(task.mandate, { policy })) return false;
    if (signal.source.channel === 'desktop') return !currentThread.sourceKey
      && ownerScope.sessionIds.includes(signal.source.sessionId) && (signal.source.threadId || 'main') === threadId;
    return currentThread.sourceKey === channelSessionKey(signal.source)
      && channelSessionKey(currentThread.source) === currentThread.sourceKey;
  }
  async function mayPublishTaskReply(threadId, request) {
    const bindings = request.source?.resultBatch;
    if (!bindings) return mayReplyToTask(threadId, request.id);
    const context = await replyContext(threadId);
    const { requests = [] } = context[0];
    const members = requests.filter(row => row.threadId === threadId && row.batchMessageId === request.id);
    if (members.length !== bindings.length) return false;
    const checks = await Promise.all(bindings.map(({ taskId, eventKey }) => {
      const row = members.find(item => item.taskReply.taskId === taskId && item.taskReply.eventKey === eventKey);
      return row && mayReplyToTask(threadId, row.messageId, context);
    }));
    return checks.every(Boolean);
  }
  async function inspectWatchdog(signal) {
    try { return inspectWatchdogRouterSignal(store.orchestration, signal, await readWatchdogFacts?.(), { now: now() }); }
    catch { return { valid: false, reason: 'execution-facts-unavailable' }; }
  }
  async function definitelyUnstartedExpression(threadId, row) {
    if (row.status !== 'failed' || row.sessionId || row.suppressed || !row.messageId
      || !['result', 'state', 'watchdog'].includes(row.taskReply?.kind) || row.message?.id !== row.messageId
      || row.message.source?.kind !== taskReplySource || row.message.source.eventKey !== row.taskReply.eventKey) return false;
    // The inbox persists processing+session identity before followup. Rows that
    // failed before a session was bound also need absence from every original
    // Router session (including live, unflushed events), never a guessed replay.
    const owner = await taskOwnerScope(threadId), sessions = await ctx.sessionQuery.listSessions();
    for (const sessionId of owner.sessionIds) {
      const live = ctx.sessions.get(sessionId);
      let events;
      if (live) events = live.snapshotEvents();
      else if (sessions.some(session => session.header.id === sessionId)) {
        try { events = (await ctx.sessionQuery.readSession(sessionId)).events; }
        catch { return false; }
      } else continue;
      if (events.some(event => event.type === 'user/message' && event.data?.id === row.messageId
        || event.data?.messageId === row.messageId || event.data?.requestId === row.messageId)) return false;
    }
    const current = ((await store.getState()).requests || []).find(item => item.requestId === row.requestId);
    return current?.messageId === row.messageId && current.status === 'failed' && !current.sessionId && !current.suppressed;
  }
  async function retryUnsentTaskResult({ taskId, eventKey } = {}) {
    assertOpen();
    const skipped = reason => ({ status: 'skipped', reason });
    if (typeof taskId !== 'string' || !taskId || typeof eventKey !== 'string' || !eventKey) return skipped('invalid-identity');
    const requestId = `task-reply:${eventKey}`;
    function inspect(state, expectedMessageId) {
      const row = (state.requests || []).find(item => item.requestId === requestId);
      const signal = row?.taskReply, source = row?.message?.source;
      if (signal?.kind !== 'result' || signal.taskId !== taskId || signal.eventKey !== eventKey
        || !row.messageId || row.message?.id !== row.messageId || (expectedMessageId && row.messageId !== expectedMessageId)
        || source?.kind !== taskReplySource || source.replyKind !== 'result' || source.eventKey !== eventKey || source.taskId !== taskId)
        return { reason: 'request-unavailable' };
      if (row.suppressed || row.replyNotified || row.sessionId || !['queued', 'cancelled'].includes(row.status))
        return { reason: 'already-submitted' };
      const current = currentTaskReplySignal(store.orchestration, signal);
      if (!current) return { reason: 'result-superseded' };
      const result = store.orchestration.results(taskId).find(item => item.version === current.resultVersion);
      if (result?.reply) return { reason: 'already-published' };
      if (!result || result.notification?.messageId && result.notification.messageId !== row.messageId)
        return { reason: 'result-unavailable' };
      const origin = current.source;
      const sessionIds = origin?.channel === 'desktop' && origin.sessionId && row.threadId === (origin.threadId || 'main')
        && replaySessionIds(state, row.threadId, origin.sessionId);
      if (!sessionIds) return { reason: 'conversation-unavailable' };
      return { row, signal: current, sessionIds };
    }
    const { reason, row, sessionIds } = inspect(await store.getState());
    if (reason) return skipped(reason);
    const accepted = { status: 'accepted', messageId: row.messageId };
    if (row.status === 'queued') { void runtime.inbox.drain(row.threadId); return accepted; }

    // A bound request or any recorded admission, preparation or publication
    // is evidence that this identity has already reached a Router session.
    const recorded = events => events.some(({ type, data }) => data?.messageId === row.messageId
      || data?.requestId === row.messageId || data?.taskReplyEventKey === eventKey
      || (type === 'user/message' && (data?.id === row.messageId || data?.source?.eventKey === eventKey)));
    const liveRecorded = sessionId => {
      const live = ctx.sessions.get(sessionId);
      return live && recorded(live.snapshotEvents());
    };
    try {
      for (const sessionId of sessionIds) {
        if (liveRecorded(sessionId) || recorded((await ctx.sessionQuery.readSession(sessionId)).events)) return skipped('already-recorded');
      }
    } catch { return skipped('session-unavailable'); }

    // Serialize with inbox and conversation updates. The same message can be
    // requeued once, even when two recovery calls read the cancelled receipt.
    let outcome;
    await updateState(state => {
      const next = inspect(state, row.messageId);
      if (next.reason) { outcome = skipped(next.reason); return {}; }
      if (next.sessionIds.length !== sessionIds.length || next.sessionIds.some(id => !sessionIds.includes(id)) || isStopped()) {
        outcome = skipped('conversation-changed'); return {};
      }
      if (sessionIds.some(liveRecorded)) { outcome = skipped('already-recorded'); return {}; }
      outcome = accepted;
      if (next.row.status === 'queued') return {};
      const message = { ...next.row.message, source: taskReplyMessageSource(next.signal, row.threadId),
        content: [{ type: 'text', text: taskReplyInstruction(next.signal) }] };
      return { requests: state.requests.map(item => item.requestId === requestId
        ? { ...item, message, taskReply: next.signal, status: 'queued', error: undefined, updatedAt: new Date(now()).toISOString() }
        : item) };
    });
    if (outcome.status === 'accepted') void runtime.inbox.drain(row.threadId);
    return outcome;
  }
  async function retryTaskExpression(threadId, row, signal, { allowStarted = false } = {}) {
    if (row.status !== 'failed' && !(allowStarted && row.status === 'processed' && row.sessionId)
      || row.sessionId && !allowStarted) return false;
    const retryAt = row.retryAt ?? Date.parse(row.updatedAt || row.createdAt) + Math.min(300_000, 30_000 * 2 ** Math.min(4, (row.attempt || 1) - 1));
    if (row.retryAt === undefined) await updateState(state => ({ requests: state.requests.map(item => item.requestId === row.requestId
      && item.messageId === row.messageId ? { ...item, retryAt } : item) }));
    if (!(now() >= retryAt) || !(allowStarted && row.sessionId || await definitelyUnstartedExpression(threadId, row))
      || !await mayReplyToTask(threadId, row.messageId)) return false;
    await runtime.inbox.enqueueTaskReply({ threadId, signal, retry: true, retryMessageId: row.messageId });
    return true;
  }
  const completing = new Map();
  const patchReply = (row, patch) => updateState(state => ({ requests: (state.requests || []).map(item =>
    item.requestId === row.requestId && item.messageId === row.messageId ? { ...item, ...patch } : item) }));
  function settleTaskReply(row) {
    if (isStopped() || !row.taskReply || row.replyNotified || row.suppressed
      || !row.sessionId || !['processed', 'failed'].includes(row.status) || (row.replyRetryAt || 0) > now()) return Promise.resolve(false);
    if (completing.has(row.messageId)) return completing.get(row.messageId);
    const requestId = row.batchMessageId || row.messageId;
    const operation = (async () => {
      try {
        const session = ctx.sessions.get(row.sessionId);
        if (session) await ctx.sessions.flush(session);
        const { events } = await ctx.sessionQuery.readSession(row.sessionId);
        const request = events.find(event => event.type === 'user/message' && event.data?.id === requestId)?.data;
        if (!isHostReplyRequest(request) || (row.batchMessageId
          ? !request.source.resultBatch?.some(item => item.taskId === row.taskReply.taskId && item.eventKey === row.taskReply.eventKey)
          : request.source.eventKey !== row.taskReply.eventKey)) return false;
        const hidden = events.find(event => hostReplyPublicationOf(event, request));
        const suppressed = hidden?.data.suppressed || events.some(event => event.type === 'plugin:benchgo-plugin/chat-publication'
          && event.ignorable === true && event.data?.requestId === requestId && event.data.suppressed);
        if (!await mayReplyToTask(row.threadId, row.messageId) || suppressed && !row.batchMessageId) {
          await patchReply(row, { suppressed: true, replyNotified: true });
          return true;
        }
        if (suppressed) {
          await runtime.inbox.enqueueTaskReply({ threadId: row.threadId, signal: row.taskReply, retry: true, retryMessageId: row.messageId });
          return true;
        }
        if (row.taskReply.kind === 'result' && !isTaskResultReplyRequest(request)) {
          // A known-unsent pre-upgrade notice joins the current inbox once;
          // its private draft never becomes a second publishing mechanism.
          await runtime.inbox.enqueueTaskReply({ threadId: row.threadId, signal: row.taskReply, retry: true, retryMessageId: row.messageId });
          return true;
        }
        let messages = projectChatMessages(events).filter(message => message.role === 'assistant' && message.requestId === requestId);
        // State/approval history keeps its existing publication identity.
        if (!messages.length && !isTaskResultReplyRequest(request) && hidden?.data.text) messages = [{
          id: `reply:${row.messageId}`, requestId: row.messageId, seq: hidden.seq, role: 'assistant', text: hidden.data.text,
        }];
        if (!messages.length) return false;
        let signals;
        if (row.batchMessageId && row.taskReply.source.channel !== 'desktop') {
          const members = ((await store.getState()).requests || []).filter(item => item.batchMessageId === requestId);
          signals = request.source.resultBatch.map(binding => members.find(item => item.taskReply.eventKey === binding.eventKey)?.taskReply);
          if (signals.some(signal => !signal)) return false;
        }
        try {
          await runtime.onTaskReply?.({ signal: row.taskReply, signals, sessionId: row.sessionId, requestId, messages });
        } catch (error) {
          if (signals?.some(signal => !currentTaskReplySignal(store.orchestration, signal))) return false;
          throw error;
        }
        await patchReply(row, { replyNotified: true, replyRetryAt: undefined, replyError: undefined });
        return true;
      } catch (error) {
        await patchReply(row, { replyRetryAt: now() + 30000, replyError: String(error.code || error.name || 'UNKNOWN').slice(0, 100) });
        return true; // A failed sink must never cause the model to speak again.
      }
    })();
    completing.set(row.messageId, operation);
    operation.finally(() => { if (completing.get(row.messageId) === operation) completing.delete(row.messageId); }).catch(() => {});
    return operation;
  }
  return {
    mayPublishTaskReply, settleTaskReply, retryUnsentTaskResult,
    async disposeTaskReplies() { await Promise.allSettled([...completing.values()]); },
    async notifyWatchdogSignal(observation, { principal } = {}) {
      assertOpen();
      const signal = watchdogRouterSignal(store.orchestration, observation, principal);
      const threadId = signal.source.channel === 'desktop' ? signal.source.threadId || 'main' : 'main';
      const state = await store.getState();
      const previous = (state.requests || []).find(row => row.requestId === `task-reply:${signal.eventKey}`);
      const inspection = await inspectWatchdog(signal);
      let suppressReason = inspection.valid ? undefined : inspection.reason;
      if (!suppressReason) {
        try {
          const [scope, current, policy] = await Promise.all([taskOwnerScope(threadId), thread(threadId), readAssessmentPolicy(store, ctx.workspaceRegistry, threadId)]);
          const task = signal.taskId && store.orchestration.getTask(signal.taskId);
          if (current.archived || current.sourceKey || task && !validateTaskMandate(task.mandate, { policy })
            || signal.source.channel === 'desktop' && !scope.sessionIds.includes(signal.source.sessionId)) suppressReason = 'conversation-unavailable';
        } catch { suppressReason = 'conversation-unavailable'; }
      }
      const row = await runtime.inbox.enqueueTaskReply({ threadId, signal, suppressReason });
      return { accepted: true, id: observation.id,
        ...(previous || row.taskReply.observation.id !== observation.id ? { duplicate: true } : {}),
        status: row.status, ...(row.suppressed ? { suppressed: true, reason: row.suppressionReason } : {}) };
    },
    async retryTaskReplies() {
      if (isStopped()) return;
      for (const row of ((await store.getState()).requests || []).filter(item => ['result', 'state', 'watchdog'].includes(item.taskReply?.kind) && !item.suppressed)) {
        if (row.batchMessageId && row.taskReply.source.channel !== 'desktop'
          && store.orchestration.routerReplyBatchSuperseded(row.batchMessageId)) {
          if (await mayReplyToTask(row.threadId, row.messageId))
            await runtime.inbox.enqueueTaskReply({ threadId: row.threadId, signal: row.taskReply, retry: true, retryMessageId: row.messageId });
          else await patchReply(row, { suppressed: true, replyNotified: true });
          continue;
        }
        if (row.replyNotified) continue;
        if ((row.replyRetryAt || 0) > now()) continue;
        if (await settleTaskReply(row)) continue;
        // Only a known failed/completed expression may retry. Ambiguous and
        // cancelled turns keep their original identity for normal recovery.
        await retryTaskExpression(row.threadId, row, row.taskReply, { allowStarted: row.taskReply.kind !== 'watchdog' });
      }
    },
    async notifyApprovalPending(identity) {
      assertOpen();
      // Flush the official writer before reading its durable audit; a missing
      // audit is never converted into a synthetic approval or guessed reminder.
      const session = ctx.sessions.get(identity.sessionId);
      if (!session) return { status: 'suppressed', reason: 'worker-unavailable' };
      await ctx.sessions.flush(session);
      const { events } = await ctx.sessionQuery.readSession(identity.sessionId);
      const signal = approvalReminderSignal(store.orchestration, identity, events, now());
      if (!signal) return { status: 'suppressed', reason: 'approval-unavailable' };
      const threadId = signal.source.threadId || 'main';
      const [scope, current, policy] = await Promise.all([taskOwnerScope(threadId), thread(threadId), readAssessmentPolicy(store, ctx.workspaceRegistry, threadId)]);
      if (current.archived || current.sourceKey || !scope.sessionIds.includes(signal.source.sessionId)
        || !validateTaskMandate(store.orchestration.getTask(signal.taskId).mandate, { policy }))
        return { status: 'suppressed', reason: 'conversation-unavailable' };
      return runtime.inbox.enqueueTaskReply({ threadId, signal });
    },
    async notifyTaskResult(delivery) {
      assertOpen();
      const signal = taskReplySignal(store.orchestration, delivery);
      if (!signal) return { status: 'suppressed', reason: 'task-superseded' };
      let threadId;
      try {
        if (signal.source.channel === 'desktop') {
          threadId = signal.source.threadId || 'main';
          const [scope, current] = await Promise.all([taskOwnerScope(threadId), thread(threadId)]);
          if (!scope.sessionIds.includes(signal.source.sessionId) || current.archived || current.sourceKey)
            return { status: 'suppressed', reason: 'conversation-unavailable' };
        } else {
          const sourceKey = channelSessionKey(signal.source);
          const existing = (await store.getState()).threads.find(row => row.sourceKey === sourceKey);
          if (existing?.archived) return { status: 'suppressed', reason: 'conversation-unavailable' };
          const current = existing || await ensureSourceThread({ sourceKey,
            title: `${signal.source.channel} · ${signal.source.topicId || signal.source.conversationId || signal.source.sourceType}`,
            source: signal.source });
          threadId = current.id;
        }
      } catch (cause) {
        throw Object.assign(new Error('Router 原来源会话暂时不可用', { cause }), { code: 'ROUTER_SOURCE_UNAVAILABLE' });
      }
      const row = await runtime.inbox.enqueueTaskReply({ threadId, signal });
      if (row.suppressed || row.status === 'cancelled' || !await mayReplyToTask(threadId, row.messageId))
        return { status: 'suppressed', reason: 'task-superseded' };
      void settleTaskReply(row).catch(error => ctx.logger?.warn?.(`SuperAgent reply bookkeeping: ${error.code || error.name}`));
      return { status: 'accepted', messageId: row.messageId };
    },

  };
}
