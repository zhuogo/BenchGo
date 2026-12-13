import { isChatUserMessage, readAdmittedQuestionReply } from '../src/question-reply.mjs';
import { isTaskResultReplyRequest, isUserStoppedTurn } from '../../base/shared/public-chat-record.mjs';

/** Display only facts in the official projection; never inspect private tool arguments. */
export function conversationActivity(session = {}, chat, pendingInteraction, history) {
  if (session.openState === 'error') return { kind: 'error', label: '会话连接失败' };
  if (session.openState === 'loading') return { kind: 'connecting', label: '正在连接', subtle: true };
  if (pendingInteraction) return { kind: 'waiting', label: pendingInteraction.kind === 'question' ? '等待你的回答' : '等待你的确认' };
  if (!session.running) {
    // These are Host-accepted local echoes. A durable public user message can
    // already be visible while the official echo awaits its display handoff.
    const admitted = new Set();
    for (const node of chat?.legacy?.nodes || []) {
      if (!['user', 'steering'].includes(node.kind) || !Number.isFinite(node.seq) || node.parentCallId || !isChatUserMessage(node)
        || node.source.kind === 'user-question-reply' && !readAdmittedQuestionReply(node)) continue;
      admitted.add(node.source.rpcId || node.source.requestId);
    }
    if (!session.sessionId || !history?.sessionId || session.sessionId === history.sessionId) {
      for (const message of history?.messages || []) {
        if (message.role !== 'user' || message.parentCallId || message.source && !isChatUserMessage(message)) continue;
        admitted.add(message.rpcId || message.requestId || message.source?.rpcId || message.source?.requestId);
      }
    }
    return session.pendingSubmissions?.some(pending => typeof pending.requestId === 'string' && pending.requestId && !admitted.has(pending.requestId))
      ? { kind: 'waiting', label: '等待处理' } : null;
  }
  const rows = chat?.legacy;
  const call = rows?.runningCalls?.findLast(item => !item.parentCallId);
  if (call) {
    const kind = ['assistant_session_search', 'assistant_memory_search'].includes(call.name) ? 'search'
      : ['read_assessment_source', 'assistant_ledger_read', 'assistant_capabilities', 'assistant_models', 'assistant_device_status'].includes(call.name) ? 'read' : 'tool';
    return { kind: kind === 'search' ? 'search' : 'work', label: kind === 'search' ? '搜索中' : '工作中' };
  }
  const retry = rows?.nodes?.at(-1);
  if (retry?.kind === 'model-retry' && retry.retryState === 'scheduled') return { kind: 'waiting', label: '模型请求失败，等待重试' };
  const blocks = rows?.partial?.blocks || [];
  if (blocks.some(block => block.kind === 'text')) return { kind: 'reply', label: '正在回复', subtle: true };
  return { kind: 'waiting', label: '正在处理', subtle: true };
}

const replyText = call => {
  const args = call.args;
  if (!args || args.invalid || args.keys().some(key => key !== 'text')) return null;
  const text = args.text('text');
  return typeof text === 'string' && text.trim() && text.length <= 16000 ? text : null;
};

// History can be one request behind the official live view. Only a host-admitted
// user node tied to a persisted message/receipt may bridge that refresh window.
function activeIdentity(history, rows, turn, users, boundary) {
  if (!Number.isSafeInteger(turn) || (!boundary && rows.turnEnds?.has(turn))) return null;
  const active = history.activeReply;
  const node = [...(rows.nodes || [])].reverse().find(item => ['user', 'steering'].includes(item.kind)
    && (!boundary || item.seq > boundary.start.seq && item.seq < (boundary.end?.seq ?? Infinity)));
  if (active?.turn === turn && Number.isFinite(active.retrySeq) && !(node?.seq > active.retrySeq) && users.has(active.requestId)) {
    return { ...active, seq: active.retrySeq };
  }
  if (isTaskResultReplyRequest(node) && typeof node.messageId === 'string' && node.messageId
    && Number.isFinite(node.seq)) {
    const priorEnd = Math.max(-1, ...[...(rows.turnEnds || [])].filter(([ended]) => ended < turn).map(([, seq]) => seq));
    return node.seq > priorEnd && (!active || active.turn === turn && active.requestId === node.messageId)
      ? { turn, requestId: node.messageId, seq: node.seq, time: node.time, internal: true } : null;
  }
  if (active && !boundary) return active.turn === turn && users.has(active.requestId)
    ? { ...active, seq: users.get(active.requestId).seq } : null;
  if (active && active.turn !== turn) return null;
  if (!isChatUserMessage(node) || !Number.isFinite(node.seq)) return null;
  const priorEnd = Math.max(-1, ...[...(rows.turnEnds || [])].filter(([ended]) => ended < turn).map(([, seq]) => seq));
  if (node.seq <= priorEnd) return null;
  const question = readAdmittedQuestionReply(node);
  if (node.source.kind === 'user-question-reply' && !question) return null;
  const rpcId = node.source.rpcId || node.source.requestId;
  const user = [...users.values()].find(item => (node.messageId && item.id === node.messageId) || item.seq === node.seq || (rpcId && item.rpcId === rpcId) || (question && item.callId === question.callId));
  if (user) return !active || active.requestId === user.id ? { turn, requestId: user.id, seq: node.seq } : null;
  const receipt = (history.requests || []).find(item => ((rpcId && item.requestId === rpcId) || (question && item.questionReply?.callId === question.callId))
    && item.sessionId === history.sessionId && typeof item.messageId === 'string'
    && ['processing', 'prepared'].includes(item.status));
  return receipt && (!active || active.requestId === receipt.messageId) ? { turn, requestId: receipt.messageId, seq: node.seq } : null;
}

const publicText = blocks => (blocks || []).filter(block => block.kind === 'text' && typeof block.text === 'string').map(block => block.text).join('\n');

const historyIndexes = new WeakMap();
function replyHistoryIndex(messages) {
  let index = historyIndexes.get(messages);
  if (index) return index;
  const published = new Set(), users = new Map(), ids = new Set();
  for (const row of messages) {
    ids.add(row.id);
    if (row.role === 'user') users.set(row.id, row);
    if (row.role === 'assistant' && row.kind === 'final' && !row.segment) published.add(row.requestId);
  }
  index = { published, users, ids };
  historyIndexes.set(messages, index);
  return index;
}

const NO_MESSAGES = [];

// Each official step settles independently. Derive the whole request from those
// nodes plus its current step, never from a second cache of streamed reply text.
function ordinaryReply(history, chat, users, published, running, make, publication) {
  const rows = chat.legacy;
  const turn = chat.timeline?.turns.get(chat.timeline.turnOrder.at(-1));
  if (chat.timeline && !turn?.start) return [];
  const beforeEnd = turn?.end?.seq ?? Infinity;
  const inTurn = node => Number.isFinite(node.seq) && node.seq > (turn?.start?.seq ?? -Infinity) && node.seq < beforeEnd;
  const boundaries = turn ? (rows.nodes || []).filter(node => ['user', 'steering'].includes(node.kind) && inTurn(node)) : [];
  const prior = [];
  // A steering message changes the active request, not the identity or
  // visibility of text already settled for the preceding human request.
  for (let index = 0; index + 1 < boundaries.length; index++) {
    const node = boundaries[index], next = boundaries[index + 1];
    if (!isChatUserMessage(node)) continue;
    const request = activeIdentity({ ...history, activeReply: null }, { ...rows,
      nodes: (rows.nodes || []).filter(item => item.seq < next.seq) }, turn?.turn ?? rows.partial?.turn, users, turn);
    if (!request || published.has(request.requestId)) continue;
    for (const part of rows.nodes || []) {
      if (part.kind !== 'assistant' || part.turn !== request.turn || !part.messageId || part.interrupted || part.parentCallId
        || !inTurn(part) || part.seq <= request.seq || part.seq >= next.seq) continue;
      const text = publicText(part.blocks);
      if (text.trim()) prior.push(make(request.requestId, text, false, part.time,
        `:${request.turn}:${part.step ?? part.messageId}`, part.seq));
    }
  }
  const reason = turn?.end?.data?.reason;
  const stopped = isUserStoppedTurn(reason);
  if (!publication && (turn?.end ? reason?.kind !== 'completed' && !stopped : !running)) return prior;
  const active = activeIdentity(history, rows, turn?.turn ?? rows.partial?.turn, users, turn);
  if (!active || published.has(active.requestId)) return prior;
  // A batch is displayed only after its shared publication survives the host checks.
  if ((rows.nodes || []).some(node => node.messageId === active.requestId && node.source?.resultBatch)) return prior;
  if (stopped && active.internal && !publication) return prior;
  // The official interrupted node can arrive before turn/end. Bridge the live
  // partial to that durable node using the same request and step identity.
  const retainInterrupted = !active.internal && !publication && (stopped || !turn?.end && running);
  const nodes = (rows.nodes || []).filter(node => node.kind === 'assistant' && node.turn === active.turn
    && node.messageId && (!node.interrupted || retainInterrupted) && !node.parentCallId && Number.isFinite(node.seq)
    && node.seq > (active.seq ?? turn?.start?.seq ?? Infinity) && node.seq < (turn?.end?.seq ?? Infinity)
    && (!publication || Number.isSafeInteger(publication.step) && node.step < publication.step));
  const parts = nodes.map(node => make(active.requestId, publicText(node.blocks), !turn?.end && !publication && !node.interrupted, node.time,
    `:${active.turn}:${node.step ?? node.messageId}`, node.seq)).filter(row => row.text.trim());
  const partial = rows.partial;
  const step = turn?.steps?.at(-1);
  if (!publication && running && !turn?.end && partial?.turn === active.turn && !partial.parentCallId
    && (!step || partial.step === step.step && !step.end)
    // A delayed partial must not duplicate or revive an already settled step.
    && !nodes.some(node => Number.isSafeInteger(partial.step) && node.step >= partial.step)) {
    const text = publicText(partial.blocks);
    const seq = Math.max(active.seq ?? -1, step?.start?.seq ?? -1, ...(rows.nodes || []).map(node => node.seq).filter(Number.isFinite)) + 0.5;
    if (text.trim()) parts.push(make(active.requestId, text, true, active.time ?? users.get(active.requestId)?.time, `:${active.turn}:${partial.step ?? 0}`, seq));
  }
  return [...prior, ...parts];
}

/** Router text is public conversation; reasoning and tool payloads stay private. */
export function projectReplyRows({ history = {}, chat, sessionId, running = false } = {}) {
  if (!sessionId || sessionId !== history.sessionId || !chat?.legacy) return [];
  const { published, users, ids } = replyHistoryIndex(history.messages || NO_MESSAGES);
  const rows = chat.legacy;
  const admitted = new Set((rows.nodes || []).filter(isTaskResultReplyRequest).map(node => node.messageId).filter(Boolean));
  const make = (requestId, text, streaming, time, segment = '', seq) => ({
    id: `reply:${requestId}${segment}`, key: `message:reply:${requestId}${segment}`, requestId, ...(segment ? { segment: true } : {}),
    role: 'assistant', kind: 'final', text, content: [{ type: 'text', text }], streaming, time: time ?? users.get(requestId)?.time,
    ...(Number.isFinite(seq) ? { seq } : {}),
  });
  // Executed publication is authoritative, even when history is one refresh behind.
  for (const call of [...(rows.nodes || [])].reverse()) {
    if (call.kind !== 'tool-result' || call.name !== 'assistant_reply' || call.parentCallId || call.isError) continue;
    let result;
    try { result = JSON.parse((call.content || []).filter(block => block.type === 'text').map(block => block.text).join('')); }
    catch { continue; }
    if (result?.published !== true || !(users.has(result.requestId) || admitted.has(result.requestId)) || published.has(result.requestId)) continue;
    const text = replyText(call);
    if (text) return [...ordinaryReply(history, chat, users, new Set(), running, make, call), make(result.requestId, text.trim(), false, call.time, '', call.seq)]
      .filter(row => !ids.has(row.id));
  }
  if (!running) return ordinaryReply(history, chat, users, published, running, make).filter(row => !ids.has(row.id));
  // Explicit publication takes precedence when the model chooses it. Streaming
  // ordinary public text must not depend on that optional model tool choice.
  for (const call of [...(rows.runningCalls || [])].reverse()) {
    if (call.name !== 'assistant_reply' || call.parentCallId) continue;
    const turn = chat.timeline?.turns.get(chat.timeline.turnOrder.at(-1));
    if (turn && (turn.turn !== call.turn || turn.end)) continue;
    const step = turn?.steps?.at(-1);
    if (step && (call.step !== step.step || step.end)) continue;
    const active = activeIdentity(history, rows, call.turn, users, turn), text = replyText(call);
    if (active?.internal && (rows.nodes || []).some(node => node.messageId === active.requestId && node.source?.resultBatch)) continue;
    if (active && !published.has(active.requestId) && text) return [...ordinaryReply(history, chat, users, published, running, make, call), make(active.requestId, text, true, call.time || users.get(active.requestId)?.time, '', call.seq ?? (rows.nodes?.at(-1)?.seq ?? active.seq ?? -1) + 0.5)]
      .filter(row => !ids.has(row.id));
  }
  return ordinaryReply(history, chat, users, published, running, make).filter(row => !ids.has(row.id));
}

/** Single-message consumers can still inspect the current reply. */
export function projectReplyStream(options) { return projectReplyRows(options).at(-1) || null; }
