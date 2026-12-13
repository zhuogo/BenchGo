import { channelMessageRecordOf, channelMessageRecordType } from './channel-session-record.mjs';
import { chatPublicationRecordOf, hostReplyPublicationOf, isHostReplyRequest, isTaskResultReplyRequest, isUserStoppedTurn } from '../../base/shared/public-chat-record.mjs';
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store';
import { mediaResultFile, NATIVE_MEDIA_RESULT } from '../../media/shared/generation-result.mjs';
import { fallbackRequestIds, readModelFallbacks, modelFallbackType } from './model-fallback.mjs';
import { questionBatch, questionAnswers, questionReplyText, readQuestionReply } from './question-reply.mjs';
import { approvalChatBinding } from './approval-chat-binding.mjs';
import { routerRecoveryRequests, routerRecoverySource } from './router-recovery.mjs';
import { isBotConsultation } from './bots.mjs';

export const chatPublicationType = 'plugin:benchgo-plugin/chat-publication';
const fail = message => Object.assign(new Error(message), { code: 'CHAT_PUBLICATION_REJECTED' });
const userEvent = (event, events) => event.type === 'user/message' && (event.data?.source?.kind === 'user' || readQuestionReply(event.data, events));
// Retired execution prompts still delimit replies when replaying old transcripts.
export const isLegacyExecutionInput = request => request?.source?.kind === 'benchgo-execution-input';
const internalReply = request => isHostReplyRequest(request) || isLegacyExecutionInput(request) || isBotConsultation(request);
const conversationalReply = request => !internalReply(request) || isTaskResultReplyRequest(request);
const replyEvent = (event, events) => userEvent(event, events) || event.type === 'user/message' && internalReply(event.data);
const isRetryEvent = event => event.type === 'user/message' && event.data.source?.kind === 'retry' && event.data.content?.length === 0;
// Resolve internal notices to their original identity so they cannot
// accidentally become a reply to the preceding human message.
const replyContinuations = events => {
  const result = fallbackRequestIds(events);
  if (events.some(event => event.type === 'user/message' && event.data?.source?.kind === routerRecoverySource)) {
    for (const [noticeId, requestId] of routerRecoveryRequests(events, result).requests) result.set(noticeId, requestId);
  }
  const states = new Set(events.filter(event => event.type === 'user/message' && internalReply(event.data)).map(event => event.data.id));
  for (const plan of readModelFallbacks(events).values()) {
    if (!plan.cancelled && states.has(plan.requestId)
      && events.some(event => event.type === 'user/message' && event.data?.id === plan.message.id
        && event.data.source?.fallbackId === plan.id)) result.set(plan.message.id, plan.requestId);
  }
  if (!events.some(isRetryEvent)) return result;
  // The official empty prompt continues the immediately preceding failed turn.
  let turn, requestId, failedRequestId;
  for (const event of events) {
    if (event.type === 'turn/start') {
      turn = event.data.turn;
      requestId = undefined;
    } else if (turn !== undefined && event.type === 'user/message') {
      if (isRetryEvent(event) && !requestId && failedRequestId) {
        result.set(event.data.id, failedRequestId);
      }
      if (replyEvent(event, events)) requestId = event.data.id;
      else if (result.has(event.data.id)) requestId = result.get(event.data.id);
    } else if (event.type === 'turn/end' && event.data.turn === turn) {
      failedRequestId = event.data.reason?.kind === 'error' && !states.has(requestId) ? requestId : undefined;
      turn = undefined;
    }
  }
  return result;
};
const textBlocks = content => (content || []).filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => ({ type: 'text', text: block.text }));
function withMediaFailures(text, request) {
  if (!isTaskResultReplyRequest(request) || !request.source.mediaFailures?.length) return text;
  const failures = request.source.mediaFailures.filter(detail => !text.includes(detail));
  if (!failures.length) return text;
  return [text, ...failures.map(detail => '> ' + detail.replace(/[\\`*_\[\]<>]/gu, '\\$&').replace(/\r?\n/gu, '\n> '))].filter(Boolean).join('\n\n');
}
const publicUsage = value => {
  const entries = ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens']
    .filter(key => Number.isFinite(value?.[key]) && value[key] >= 0).map(key => [key, value[key]]);
  return entries.length ? Object.fromEntries(entries) : undefined;
};

/** Identity only: raw execution content is never returned as a reply draft. */
export function activeChatReply(events, { includeInternal = false } = {}) {
  const continuations = replyContinuations(events);
  let turn, requestId, retrySeq;
  for (const event of events) {
    if (event.type === 'turn/start') { turn = event.data?.turn; requestId = undefined; retrySeq = undefined; }
    else if (turn !== undefined && replyEvent(event, events)) { requestId = event.data.id; retrySeq = undefined; }
    else if (turn !== undefined && event.type === 'user/message' && continuations.has(event.data?.id)) {
      requestId = continuations.get(event.data.id);
      retrySeq = isRetryEvent(event) ? event.seq : undefined;
    } else if (event.type === 'turn/end' && event.data?.turn === turn) { turn = undefined; requestId = undefined; }
  }
  const request = events.find(event => event.type === 'user/message' && event.data?.id === requestId)?.data;
  return turn !== undefined && requestId && (includeInternal || conversationalReply(request))
    ? { turn, requestId, ...(retrySeq !== undefined ? { retrySeq } : {}) } : null;
}

/** A projection, never a replacement for the private execution transcript. */
export function projectChatMessages(events, { approvalForRequest } = {}) {
  const continuations = replyContinuations(events);
  const requests = new Map(events.filter(event => replyEvent(event, events)).map(event => [event.data.id, event.data]));
  const users = new Set(), published = new Set(), channelMirrors = new Set(), rows = [];
  const explicit = new Set();
  for (const event of events) {
    if (replyEvent(event, events)) users.add(event.data.id);
    else if (event.type === chatPublicationType && event.ignorable === true && event.data?.kind === 'final'
      && users.has(event.data.requestId) && conversationalReply(requests.get(event.data.requestId))
      && (typeof event.data.text === 'string' && event.data.text.trim() && event.data.text.length <= 16000
        || isTaskResultReplyRequest(requests.get(event.data.requestId)) && event.data.suppressed === true
          && event.data.text === undefined && event.data.taskReplyEventKey === requests.get(event.data.requestId).source.eventKey)) explicit.add(event.data.requestId);
  }
  users.clear();
  let turn, request, lastAssistant, publicParts = [];
  const appendParts = (requestId, { beforeStep = Infinity, stopped = false } = {}) => {
    const parts = publicParts.filter(part => (stopped || !part.data.interrupted)
      && (beforeStep === Infinity || Number.isSafeInteger(part.data.step) && part.data.step < beforeStep));
    const request = requests.get(requestId);
    if (request?.source?.resultBatch) {
      const last = parts.at(-1);
      if (!last || beforeStep !== Infinity) return false;
      const text = withMediaFailures(parts.map(part => textBlocks(part.data.message.content).map(block => block.text).join('\n')).join('\n\n'), request);
      const usage = publicUsage(last.data.usage);
      rows.push({ seq: last.seq, id: `reply:${requestId}`, role: 'assistant', kind: 'final', requestId, text,
        content: [{ type: 'text', text }], time: last.time, ...(usage ? { usage } : {}) });
      return true;
    }
    for (const part of parts) {
      const original = textBlocks(part.data.message.content).map(block => block.text).join('\n');
      const text = beforeStep === Infinity && part === parts.at(-1) ? withMediaFailures(original, request) : original;
      const usage = publicUsage(part.data.usage);
      rows.push({ seq: part.seq, id: `reply:${requestId}:${part.data.turn}:${part.data.step ?? part.data.message.id}`,
        role: 'assistant', kind: 'final', requestId, segment: true, text, content: [{ type: 'text', text }], time: part.time,
        ...(stopped ? { interrupted: true } : {}), ...(usage ? { usage } : {}) });
    }
    return parts.length > 0;
  };
  const asked = new Map(), answered = new Set();
  const finishRequestParts = () => {
    if (request?.id && !internalReply(request)
      && !explicit.has(request.id) && !published.has(request.id)) appendParts(request.id);
    publicParts = [];
  };
  for (const event of events) {
    const channelRecord = channelMessageRecordOf(event);
    if (channelRecord) {
      if (!channelMirrors.has(channelRecord.mirrorKey)) {
        channelMirrors.add(channelRecord.mirrorKey);
        rows.push({ seq: event.seq, id: `channel:${channelRecord.mirrorKey}`, kind: 'channel-message',
          role: channelRecord.direction === 'inbound' ? 'user' : 'assistant',
          direction: channelRecord.direction, mirrorKey: channelRecord.mirrorKey,
          source: { kind: 'benchgo-channel', channelSource: channelRecord.source },
          text: channelRecord.text, content: [{ type: 'text', text: channelRecord.text }], time: event.time });
      }
      continue;
    }
    if (event.type === 'turn/start') { turn = event.data?.turn; request = undefined; lastAssistant = undefined; publicParts = []; }
    if (replyEvent(event, events)) {
      // Steering starts a new request inside the same official turn. Earlier
      // public text has already been shown and keeps its original identity.
      finishRequestParts();
      users.add(event.data.id);
      request = event.data;
      lastAssistant = undefined; publicParts = [];
      if (internalReply(request)) continue;
      const question = readQuestionReply(event.data, events);
      if (question) {
        const row = { seq: event.seq, id: event.data.id, role: 'user', kind: 'question-reply', ...question,
          content: [{ type: 'text', text: question.text }], time: event.time };
        const earlier = rows.findIndex(item => item.kind === 'question-reply' && item.callId === question.callId);
        if (earlier >= 0) rows[earlier] = row;
        else rows.push(row);
        answered.add(question.callId);
      } else {
        const content = (event.data.content || []).filter(block => ['text', 'image', 'file'].includes(block?.type));
        rows.push({ seq: event.seq, id: event.data.id, role: 'user', ...(typeof event.data.source.rpcId === 'string' ? { rpcId: event.data.source.rpcId } : {}), text: textBlocks(content).map(block => block.text).join('\n'), content, time: event.time });
      }
    } else if (event.type === 'user/message' && continuations.has(event.data?.id)) {
      request = requests.get(continuations.get(event.data.id));
      lastAssistant = undefined; publicParts = [];
    } else if (event.type === chatPublicationType && event.ignorable === true) {
      const row = event.data;
      if (['bot-welcome', 'bot-consultation', 'bot-consultation-status'].includes(row?.kind)
        && typeof row.requestId === 'string' && typeof row.text === 'string' && row.text.trim()
        && (row.kind !== 'bot-consultation' || typeof row.author?.name === 'string')) {
        if (published.has(row.requestId)) continue;
        published.add(row.requestId);
        const text = row.kind === 'bot-consultation' ? `来自 ${row.author.name.replace(/[\\`*_\[\]<>]/gu, '\\$&')}\n\n${row.text}` : row.text;
        rows.push({ seq: event.seq, id: `reply:${row.requestId}`, requestId: row.requestId, role: 'assistant', kind: 'final',
          text, content: [{ type: 'text', text }], time: event.time, ...(row.author ? { author: row.author, replyTo: row.replyTo } : {}) });
        continue;
      }
      if (internalReply(requests.get(row?.requestId)) && ['state', 'approval', 'recovery', 'watchdog'].includes(requests.get(row.requestId).source.replyKind)) {
        if (users.has(row.requestId) && !published.has(row.requestId) && chatPublicationRecordOf(event, requests.get(row.requestId))) {
          published.add(row.requestId);
          const source = requests.get(row.requestId).source;
          const storedApproval = source.replyKind === 'approval' && approvalForRequest?.(row.requestId, source.eventKey);
          const approval = source.replyKind !== 'approval' ? null
            : row.taskReplyEventKey === source.eventKey && source.approval?.taskId === source.taskId
              && source.approval?.eventKey === source.eventKey ? approvalChatBinding(source.approval)
              : row.taskReplyEventKey === undefined && storedApproval?.eventKey === source.eventKey
                ? approvalChatBinding(storedApproval) : null;
          rows.push({ seq: event.seq, id: `reply:${row.requestId}`, role: 'assistant', kind: 'final', requestId: row.requestId,
            text: row.text, content: [{ type: 'text', text: row.text }], time: event.time, ...(approval ? { approval } : {}) });
        }
        continue;
      }
      if (row?.kind !== 'final' || !users.has(row.requestId) || published.has(row.requestId) || !chatPublicationRecordOf(event, requests.get(row.requestId))) continue;
      published.add(row.requestId);
      const publicationCall = events.findLast(item => item.seq < event.seq && item.type === 'tool/call'
        && item.data?.name === 'assistant_reply' && item.data.turn === turn && !item.data.parentCallId);
      if (request?.id === row.requestId && conversationalReply(request)) appendParts(row.requestId, { beforeStep: publicationCall?.data?.step ?? -Infinity });
      const usage = request?.id === row.requestId ? publicUsage(lastAssistant?.data?.usage) : undefined;
      const text = withMediaFailures(row.text, requests.get(row.requestId));
      rows.push({ seq: event.seq, id: `reply:${row.requestId}`, role: 'assistant', kind: 'final', requestId: row.requestId, text, content: [{ type: 'text', text }], time: event.time, ...(usage ? { usage } : {}) });
    } else if (event.type === 'tool/call' && event.data?.name === 'ask_user_question' && !event.data.parentCallId) {
      const questions = questionBatch(event.data.arguments);
      if (questions) asked.set(String(event.data.callId), questions);
    } else if (event.type === 'tool/result' && asked.has(String(event.data?.message?.toolCallId ?? event.data?.message?.source?.callId))) {
      const callId = String(event.data.message.toolCallId ?? event.data.message.source?.callId), questions = asked.get(callId);
      const answers = !event.data.error && questionAnswers(questions, event.data.message);
      if (answers && !answered.has(callId)) rows.push({ seq: event.seq, id: `question:${callId}`, role: 'user', kind: 'question-reply', callId, questions, answers,
        text: questionReplyText(questions, answers), content: [{ type: 'text', text: questionReplyText(questions, answers) }], time: event.time });
      if (answers) answered.add(callId);
    } else if (event.type === 'assistant/message' && turn !== undefined && event.data?.turn === turn
      && !event.data.parentCallId && event.data.message?.source?.kind === 'model') {
      if (!event.data.interrupted) lastAssistant = event;
      const text = textBlocks(event.data.message.content).map(block => block.text).join('\n');
      if (text.trim()) publicParts.push(event);
    } else if (event.type === 'turn/end') {
      if (turn !== undefined && event.data?.turn === turn && request?.id && !explicit.has(request.id) && !published.has(request.id)) {
        if (isUserStoppedTurn(event.data.reason) && !internalReply(request)) {
          appendParts(request.id, { stopped: true });
        } else if (event.data.reason?.kind === 'completed' && conversationalReply(request) && appendParts(request.id)) {
          published.add(request.id);
        } else if (event.data.reason?.kind === 'completed' && isTaskResultReplyRequest(request) && request.source.mediaFailures?.length) {
          published.add(request.id);
          const text = withMediaFailures('', request);
          rows.push({ seq: event.seq, id: `reply:${request.id}`, role: 'assistant', kind: 'final', requestId: request.id,
            text, content: [{ type: 'text', text }], time: event.time });
        }
      }
      turn = undefined; request = undefined; lastAssistant = undefined; publicParts = [];
    }
  }
  return rows.sort((a, b) => a.seq - b.seq);
}

/** Notification identities use the public projection; transcript text stays at this boundary. */
export function chatNotificationIdentities(events, event) {
  if (![chatPublicationType, channelMessageRecordType, 'turn/end'].includes(event.type)) return [];
  const start = events.findLastIndex(row => row.type === 'turn/start');
  const tail = event.type === channelMessageRecordType ? [event] : events.slice(Math.max(0, start));
  // Questions, internal replies and fallback turns can reference earlier events.
  // Ordinary human turns are self-contained and never fold old conversation history.
  const source = tail.some(row => row.type === modelFallbackType
    || row.type === 'user/message' && !['user', 'runtime-context'].includes(row.data?.source?.kind)) ? events : tail;
  const rows = projectChatMessages(source).filter(row => row.role === 'assistant' && !row.interrupted && row.text?.trim()
    && (event.type === chatPublicationType ? row.requestId === event.data?.requestId : row.seq >= (tail[0]?.seq ?? 0)));
  return [...new Map(rows.map(row => row.kind === 'channel-message' ? [`channel:${row.mirrorKey}`, { mirrorKey: row.mirrorKey }]
    : [`request:${row.requestId}`, { requestId: row.requestId }])).values()];
}

/** Only the owner Router can publish; Worker/tool output has no publication authority. */
export function installChatPublication(scope, agent, { onPublish, canPublish, appendRecord = appendPluginRecord } = {}) {
  const permitted = request => !isLegacyExecutionInput(request) && (!internalReply(request) || (canPublish ? canPublish(request) : false));
  scope.on?.('agent/turn-stopping', async ({ agent: subject, turn, signal }) => {
    if (subject !== agent) return;
    const events = agent.session.snapshotEvents(), active = activeChatReply(events, { includeInternal: true });
    const request = events.find(event => event.type === 'user/message' && event.data?.id === active?.requestId)?.data;
    if (isTaskResultReplyRequest(request)) {
      if (active.turn !== turn) return;
      if (!await permitted(request)) {
        if (events.some(event => event.type === chatPublicationType && event.data?.kind === 'final' && event.data.requestId === request.id)) return;
        signal?.throwIfAborted();
        appendRecord(agent.session, chatPublicationType, { kind: 'final', requestId: request.id,
          taskReplyEventKey: request.source.eventKey, suppressed: true });
        return;
      }
      const groupId = `task-media:${request.source.eventKey}`;
      const delivered = new Set(events.filter(event => event.type === NATIVE_MEDIA_RESULT && event.data?.groupId === groupId)
        .map(event => mediaResultFile(event.data)?.url));
      for (const item of request.source.media ?? []) {
        const file = mediaResultFile(item);
        if (!file || delivered.has(file.url)) continue;
        signal?.throwIfAborted();
        appendRecord(agent.session, NATIVE_MEDIA_RESULT, { ...item, groupId });
        delivered.add(file.url);
      }
      return;
    }
    if (internalReply(request) && !isTaskResultReplyRequest(request)) {
      if (active.turn !== turn || events.some(event => hostReplyPublicationOf(event, request))) return;
      const last = events.findLast(event => event.type === 'assistant/message' && event.data?.turn === turn)?.data?.message;
      if (last?.source?.kind !== 'model' || last.content?.some(block => block.type === 'tool-call')) return;
      const text = textBlocks(last.content).map(block => block.text).join('\n');
      if (!text.trim() || text.length > 16000 || !await permitted(request)) return;
      signal?.throwIfAborted();
      appendRecord(agent.session, chatPublicationType, { kind: 'task-reply', requestId: request.id,
        taskReplyEventKey: request.source.eventKey, text });
      return;
    }
  });
  scope.tools.register({
    name: 'assistant_reply',
    description: 'Publish your natural conversational reply and end this turn. Choose the wording and detail yourself. A task result admitted for conversation publishes normally. Other internal task notices retain host delivery; an internal state or approval notice may use suppress=true when no interruption is needed. This grants no approval or action authority.',
    parameters: { type: 'object', properties: { text: { type: 'string', minLength: 1, maxLength: 16000 }, suppress: { type: 'boolean' } }, additionalProperties: false },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    execute({ text, suppress = false }, execution) {
      execution.signal?.throwIfAborted();
      if (execution.agent !== agent) throw fail('正式回复身份无效');
      const events = agent.session.snapshotEvents();
      const active = activeChatReply(events, { includeInternal: true });
      const request = events.findLast(event => replyEvent(event, events) && (!active || event.data.id === active.requestId))?.data;
      if (!request?.id) throw fail('没有可回复的用户请求');
      const internal = internalReply(request), kind = conversationalReply(request) ? 'final' : 'task-reply';
      if (suppress && (!internal || !['state', 'approval'].includes(request.source.replyKind) || text !== undefined)) throw fail('仅内部状态或审批提醒可选择静默');
      if (!suppress && (typeof text !== 'string' || !text.trim() || text.length > 16000)) throw fail('正式回复正文无效');
      const existing = events.find(event => kind !== 'final' ? hostReplyPublicationOf(event, request)
        : event.type === chatPublicationType && event.data?.kind === kind && event.data.requestId === request.id);
      if (existing) {
        if (existing.data.text !== text || !!existing.data.suppressed !== suppress) throw fail('本次请求已发布正式回复；不能重复或改写已发送内容');
        execution.concludeTurn();
        return { published: true, duplicate: true, requestId: request.id };
      }
      const publish = allowed => {
        execution.signal?.throwIfAborted();
        if (!allowed) throw fail('任务状态或授权已变化，本次状态说明不再发布');
        appendRecord(agent.session, chatPublicationType, { kind, requestId: request.id, ...(suppress ? { suppressed: true } : { text }),
          ...(internal ? { taskReplyEventKey: request.source.eventKey } : {}) });
        execution.concludeTurn();
        onPublish?.({ requestId: request.id });
        return { published: true, requestId: request.id };
      };
      const allowed = permitted(request);
      return allowed?.then ? allowed.then(publish) : publish(allowed);
    },
  });
}
