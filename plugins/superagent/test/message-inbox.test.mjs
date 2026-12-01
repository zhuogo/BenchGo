import test from 'node:test';
import assert from 'node:assert/strict';
import { createMessageInbox, interruptedResultClaim, messageReceiptFromEvents } from '../src/message-inbox.mjs';
import { modelRouteType } from '../src/model-fallback.mjs';
import { taskReplySource } from '../src/task-reply.mjs';

function fixture(initial = {}, options = {}) {
  let state = { requests: [], ...structuredClone(initial) }, chain = Promise.resolve();
  const events = options.events || [], sent = [];
  const agent = { id: 'session', status: 'idle', followup(message) {
    sent.push(message); agent.status = 'running';
    events.push({ type: 'user/message', data: message });
  } };
  const inbox = createMessageInbox({
    getState: async () => structuredClone(state),
    updateState: change => { const result = chain.then(() => { state = { ...state, ...change(state) }; return state; }); chain = result.catch(() => {}); return result; },
    ensureSession: async () => agent, getAgent: () => agent,
    readSession: async () => ({ events }), ...options,
  });
  return { inbox, sent, events, state: () => state, agent,
    async finish(reason = { kind: 'stop' }) { events.push({ type: 'turn/end', data: { reason } }); agent.status = 'idle'; await inbox.settle('main'); },
  };
}

test('restart recognizes the official pre-step result claim before and after an interrupted closer', () => {
  const message = { id: 'result-message', source: { kind: taskReplySource, replyKind: 'result', eventKey: 'saved', taskId: 'task' } };
  const row = { messageId: message.id, message, requestId: 'task-reply:saved', taskReply: { kind: 'result', eventKey: 'saved', taskId: 'task' } };
  const event = (type, data) => ({ type, data });
  const prefix = [{ ...event(modelRouteType, { messageId: message.id }), ignorable: true },
    event('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] }), event('turn/start', { turn: 5 })];
  const claim = { target: 'next-turn', start: 0, removedCount: 1, inserted: [] };
  const compaction = [event('compaction/start', { compactionId: 'compact', turn: 5 }), event('compaction/summary', { compactionId: 'compact' }),
    event('user/message', { id: 'checkpoint', source: { kind: 'compact-checkpoint', compactionId: 'compact' } }),
    event('compaction/end', { compactionId: 'compact', turn: 5 })];
  const events = [...prefix, event('agent/inbox/spliced', claim), ...compaction];
  assert.equal(interruptedResultClaim(row, events), 5);
  const resumed = [...events, event('turn/end', { turn: 5, reason: { kind: 'interrupted' } }), event('session/end-seed', {}), event('permission/preset', {})];
  assert.equal(interruptedResultClaim(row, resumed), 5);
  assert.equal(interruptedResultClaim(row, [...resumed, event('session/end-seed', {}), event('sandbox/mode', {})]), 5);
  assert.equal(interruptedResultClaim(row, [...resumed, event('session/end-seed', { inherited: true })]), undefined);
  for (const evidence of [event('step/start', { turn: 5, step: 1 }), event('request/header', {}), event('user/message', message),
    event('turn/end', { turn: 5, reason: { kind: 'aborted', reason: { kind: 'user' } } }),
    event('plugin:benchgo-plugin/chat-publication', { requestId: message.id })]) {
    assert.equal(interruptedResultClaim(row, [...events, evidence]), undefined, evidence.type);
  }
  assert.equal(interruptedResultClaim(row, [...prefix, event('agent/inbox/spliced', { ...claim, outcome: 'canceled' })]), undefined);
  assert.equal(interruptedResultClaim(row, [...prefix, ...compaction]), undefined);
  assert.equal(interruptedResultClaim({ ...row, taskReply: { ...row.taskReply, kind: 'state' } }, events), undefined);
});

test('three consecutive requests persist, then dispatch once in order without blocking acceptance', async () => {
  const f = fixture();
  const receipts = await Promise.all(['A', 'B', 'C'].map(text => f.inbox.enqueue({ threadId: 'main', text, requestId: text })));
  assert.equal(f.state().requests.length, 3);
  assert.equal(f.sent.length, 1);
  assert.deepEqual(receipts.map(row => row.status), ['processing', 'queued', 'queued']);
  await f.finish(); await f.finish(); await f.finish();
  assert.deepEqual(f.sent.map(message => message.content[0].text), ['A', 'B', 'C']);
  assert.deepEqual((await f.inbox.state('main')).map(row => row.status), ['processed', 'processed', 'processed']);
});

test('results already queued at claim time share one durable request by audience; humans and approvals go first', async () => {
  const f = fixture({}, { currentResult: signal => signal.taskId !== 'stale' });
  f.agent.status = 'running';
  const result = (taskId, source = { channel: 'desktop' }) => ({ taskId, source, eventKey: `result:${taskId}`, kind: 'result', outcome: 'completed' });
  const a = await f.inbox.enqueueTaskReply({ threadId: 'main', signal: result('a') });
  const b = await f.inbox.enqueueTaskReply({ threadId: 'main', signal: result('b') });
  await f.inbox.enqueueTaskReply({ threadId: 'main', signal: result('other-scope', { channel: 'feishu', conversationId: 'other' }) });
  const approval = await f.inbox.enqueueTaskReply({ threadId: 'main', signal: { kind: 'approval', eventKey: 'approval', taskId: 'pending' } });
  const human = await f.inbox.enqueue({ text: 'human' });
  await f.finish(); await f.finish(); await f.finish();
  assert.deepEqual(f.sent.map(message => message.id), [human.messageId, approval.messageId, a.messageId]);
  assert.deepEqual(f.sent.at(-1).source.resultBatch.map(item => item.taskId), ['a', 'b']);
  assert.equal(f.state().requests.find(row => row.messageId === b.messageId).batchMessageId, a.messageId);
  const c = await f.inbox.enqueueTaskReply({ threadId: 'main', signal: result('c') });
  f.events.push({ type: 'turn/end', data: { reason: { kind: 'completed' } } });
  const restored = fixture(f.state(), { events: f.events, currentResult: () => true });
  await restored.inbox.recover(); await restored.finish();
  assert.equal(restored.state().requests.find(row => row.messageId === b.messageId).status, 'processed');
  assert.equal(restored.sent.at(-1).id, c.messageId);
  assert.equal(restored.sent.at(-1).source.resultBatch, undefined);
});

test('duplicate pending IDs are acknowledged and mismatched content is rejected', async () => {
  const f = fixture();
  await f.inbox.enqueue({ text: 'A', requestId: 'same' });
  const receipt = await f.inbox.enqueue({ text: 'A', requestId: 'same' });
  assert.equal(receipt.duplicate, true);
  assert.equal(f.sent.length, 1);
  await assert.rejects(f.inbox.enqueue({ text: 'B', requestId: 'same' }), /请求标识/);
});

test('a durable execution notice retains internal source identity, hides from the human queue and reconciles without replay', async () => {
  const notice = { taskId: 'task', triggerId: 'native' };
  const message = { id: 'execution-message', source: { kind: 'benchgo-execution-input', ...notice },
    content: [{ type: 'text', text: 'PRIVATE HOST INPUT' }] };
  const restored = fixture({ requests: [{ requestId: 'execution-input:native', threadId: 'main', sessionId: 'session',
    messageId: message.id, message, executionInput: notice, status: 'processing' }] }, { events: [
    { type: 'user/message', data: message }, { type: 'turn/end', data: { reason: { kind: 'completed' } } },
  ] });
  assert.deepEqual(await restored.inbox.state('main'), []);
  await restored.inbox.recover();
  assert.equal(restored.sent.length, 0);
  assert.equal(restored.state().requests[0].status, 'processed');
});

test('notification replies persist the authoritative question and reject changed associations under the same request id', async () => {
  const f = fixture();
  const replyContext = { eventId: 'delivery', taskId: 'task', instructionRevision: 1, resultVersion: 2, question: '应采用哪个范围？' };
  await f.inbox.enqueue({ text: '采用第一种', requestId: 'answer', replyContext });
  assert.deepEqual(f.sent[0].source.replyContext, replyContext);
  assert.equal(f.sent[0].source.rpcId, 'answer');
  assert.deepEqual(f.state().requests[0].message.source.replyContext, replyContext);
  assert.equal((await f.inbox.enqueue({ text: '采用第一种', requestId: 'answer', replyContext })).duplicate, true);
  await assert.rejects(f.inbox.enqueue({ text: '采用第一种', requestId: 'answer', replyContext: { ...replyContext, taskId: 'other' } }), /请求标识/);
});

test('restart resumes queued messages but reconciles dispatched IDs without replay', async () => {
  const first = fixture();
  await first.inbox.enqueue({ text: 'A', requestId: 'A' });
  await first.inbox.enqueue({ text: 'B', requestId: 'B' });
  first.events.push({ type: 'turn/end', data: { reason: { kind: 'stop' } } });
  const second = fixture(first.state(), { events: first.events });
  await second.inbox.recover();
  assert.deepEqual(second.sent.map(message => message.content[0].text), ['B']);
  assert.equal(second.state().requests[0].status, 'processed');
});

test('ambiguous prepared handoff is retained as uncertain, never silently replayed', async () => {
  const f = fixture({ requests: [{ requestId: 'old', threadId: 'main', sessionId: 'session', messageId: 'missing', status: 'prepared' }] });
  await f.inbox.recover();
  assert.equal(f.sent.length, 0);
  assert.equal(f.state().requests[0].status, 'uncertain');
  assert.match(f.state().requests[0].error, /未自动重放/);
});

test('cancel terminates accepted queued requests and keeps idempotency tombstones', async () => {
  const f = fixture();
  await f.inbox.enqueue({ text: 'A', requestId: 'A' });
  await f.inbox.enqueue({ text: 'B', requestId: 'B' });
  await f.inbox.cancel('main');
  await f.finish();
  assert.equal(f.sent.length, 1);
  assert.deepEqual((await f.inbox.state('main')).map(row => row.status), ['cancelled', 'cancelled']);
  assert.equal((await f.inbox.enqueue({ text: 'B', requestId: 'B' })).duplicate, true);
});

test('stop retains only unsubmitted Worker results for the next turn', async () => {
  const f = fixture();
  const signal = { kind: 'result', eventKey: 'result:first', taskId: 'task' };
  const interrupted = await f.inbox.enqueueTaskReply({ threadId: 'main', signal });
  await f.inbox.settle('main');
  assert.equal(f.sent.length, 1);
  const queuedSignal = { ...signal, eventKey: 'result:second' };
  const queued = await f.inbox.enqueueTaskReply({ threadId: 'main', signal: queuedSignal });
  await f.inbox.enqueueTaskReply({ threadId: 'main', signal: { ...queuedSignal, kind: 'state', eventKey: 'notice:first' } });
  await f.inbox.cancel('main', { preserveQueuedResults: true });
  await f.finish({ kind: 'aborted', reason: { kind: 'user' } });
  assert.deepEqual(f.sent.map(message => message.id), [interrupted.messageId, queued.messageId]);
  await f.finish({ kind: 'completed' });
  await f.inbox.enqueueTaskReply({ threadId: 'main', signal: queuedSignal });
  await f.inbox.settle('main');
  assert.deepEqual(f.state().requests.map(row => row.status), ['cancelled', 'processed', 'cancelled']);
  assert.equal(f.sent.length, 2);
});

test('discarding a thread during session startup cancels its queued Worker result', async () => {
  const startup = Promise.withResolvers(), release = Promise.withResolvers();
  const f = fixture({}, { getAgent: () => undefined, ensureSession: async () => {
    startup.resolve();
    await release.promise;
    return f.agent;
  } });
  await f.inbox.enqueueTaskReply({ threadId: 'main', signal: { kind: 'result', eventKey: 'result:discard', taskId: 'task' } });
  await startup.promise;
  await f.inbox.cancel('main');
  release.resolve();
  await f.inbox.settle('main');
  assert.equal(f.state().requests[0].status, 'cancelled');
  assert.equal(f.sent.length, 0);
});

test('session startup failure is durable and visible instead of forever prepared', async () => {
  const f = fixture({}, { getAgent: () => undefined, ensureSession: async () => { throw new Error('Unavailable'); } });
  const receipt = await f.inbox.enqueue({ text: 'A', requestId: 'A' });
  assert.equal(receipt.status, 'failed');
  assert.match(receipt.error, /Unavailable/);
});

test('transcript matching uses the exact message ID and records processing errors', () => {
  const request = { messageId: 'actual' };
  assert.equal(messageReceiptFromEvents(request, [{ type: 'user/message', data: { id: 'other' } }, { type: 'turn/end', data: { reason: { kind: 'stop' } } }]).status, 'uncertain');
  const result = messageReceiptFromEvents(request, [{ type: 'user/message', data: { id: 'actual' } }, { type: 'turn/end', data: { reason: { kind: 'error', error: { message: 'model unavailable' } } } }]);
  assert.deepEqual(result, { status: 'failed', error: 'model unavailable' });
});

const taskSignal = { kind: 'state', eventKey: 'notice:1', taskId: 'task', title: '整理资料', status: 'running', instructionRevision: 1,
  resultVersion: 0, state: 'continuation_wait', code: 'WORKER_TURN_INCOMPLETE', stage: 'execution', assignmentId: 'assignment', fence: 1 };

test('approval reminders wait behind in-flight and queued user messages, retain source chat and deduplicate by official ask', async () => {
  const f = fixture();
  const signal = { kind: 'approval', eventKey: 'approval:worker:official-id', taskId: 'task',
    source: { channel: 'desktop', threadId: 'main', sessionId: 'router' }, approvalId: 'official-id' };
  f.agent.status = 'running';
  await f.inbox.enqueueTaskReply({ threadId: 'main', signal });
  await f.inbox.enqueueTaskReply({ threadId: 'main', signal });
  await f.inbox.enqueue({ threadId: 'main', text: '先回答我', requestId: 'human-next' });
  assert.equal(f.sent.length, 0);
  assert.equal(f.state().requests.filter(row => row.taskReply).length, 1);
  f.agent.status = 'idle'; await f.inbox.settle('main');
  assert.equal(f.sent[0].source.kind, 'user');
  await f.finish();
  assert.deepEqual(f.sent[1].source, { kind: taskReplySource, replyKind: 'approval', eventKey: signal.eventKey, taskId: 'task' });
  assert.match(f.sent[1].content[0].text, /任务 → 审核/);
  await f.finish(); await f.inbox.enqueueTaskReply({ threadId: 'main', signal });
  assert.equal(f.sent.length, 2, 'the same official approval cannot create another reminder turn');
});

test('a decided queued approval is suppressed at dispatch without interrupting a user turn', async () => {
  let pending = true;
  const f = fixture({}, { beforeDispatch: request => !request.taskReply || pending });
  f.agent.status = 'running';
  await f.inbox.enqueueTaskReply({ threadId: 'main', signal: { kind: 'approval', eventKey: 'approval:worker:ask', taskId: 'task' } });
  pending = false; f.agent.status = 'idle'; await f.inbox.settle('main');
  assert.equal(f.sent.length, 0);
  assert.equal(f.state().requests[0].suppressed, true);
});

test('host approval binding survives queued restart and uses the actual owner thread instead of signal lookalikes', async () => {
  const signal = { kind: 'approval', eventKey: 'approval:worker:official-id', taskId: 'task',
    sessionId: 'worker', approvalId: 'official-id', callId: 'call', actionId: 'action', assignmentId: 'assignment', runId: 'run',
    ownerThreadId: 'forged-thread', approval: { actionId: 'FORGED_NESTED_ACTION' }, privateValue: 'PRIVATE' };
  const first = fixture(); first.agent.status = 'running';
  const queued = await first.inbox.enqueueTaskReply({ threadId: 'main', signal });
  const restored = fixture(JSON.parse(JSON.stringify(first.state())));
  await restored.inbox.recover(); await restored.inbox.settle('main');
  const expected = { sessionId: 'worker', callId: 'call', approvalId: 'official-id', actionId: 'action',
    taskId: 'task', assignmentId: 'assignment', runId: 'run', ownerThreadId: 'main', eventKey: signal.eventKey };
  assert.equal(restored.sent.length, 1);
  assert.equal(restored.sent[0].id, queued.messageId);
  assert.deepEqual(restored.sent[0].source.approval, expected);
  assert.doesNotMatch(JSON.stringify(restored.sent[0].source), /FORGED|PRIVATE|forged-thread/);
  await restored.finish({ kind: 'completed' });
  await restored.inbox.enqueueTaskReply({ threadId: 'main', signal });
  assert.equal(restored.sent.length, 1, 'restoring a reminder must not replay or create an approval');
});

test('queued human messages take priority over state notices, which stay out of the user inbox', async () => {
  const f = fixture();
  f.agent.status = 'running';
  await f.inbox.enqueueTaskReply({ threadId: 'main', signal: taskSignal });
  await f.inbox.enqueue({ text: '先回答我的问题', requestId: 'human' });
  assert.deepEqual((await f.inbox.state('main')).map(row => row.requestId), ['human']);
  assert.equal(f.sent.length, 0);
  f.agent.status = 'idle';
  await f.inbox.settle('main');
  assert.equal(f.sent[0].source.kind, 'user');
  assert.equal(f.sent[0].content[0].text, '先回答我的问题');
  await f.finish();
  assert.equal(f.sent[1].source.kind, taskReplySource);
  assert.deepEqual(f.sent[1].source, { kind: taskReplySource, replyKind: 'state', eventKey: taskSignal.eventKey, taskId: taskSignal.taskId });
  assert.match(f.sent[1].content[0].text, /不是用户新指令/);
  assert.match(f.sent[1].content[0].text, /本回合仅能使用 assistant_reply 或自然正文/);
  assert.ok(f.sent[1].content[0].text.endsWith(JSON.stringify(taskSignal)));
  await f.finish();
  assert.deepEqual((await f.inbox.state('main')).map(row => row.requestId), ['human']);
});

test('a state notice waits for the current human turn instead of stealing its response', async () => {
  const f = fixture();
  await f.inbox.enqueue({ text: '请先回答这个问题', requestId: 'human-active' });
  await f.inbox.enqueueTaskReply({ threadId: 'main', signal: taskSignal });
  await f.inbox.settle('main');
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].source.requestId, 'human-active');
  assert.equal(f.state().requests.find(row => row.taskReply).status, 'queued');
  await f.finish();
  assert.equal(f.sent.length, 2);
  assert.equal(f.sent[1].source.kind, taskReplySource);
  assert.equal(f.state().requests.find(row => row.requestId === 'human-active').status, 'processed');
  await f.finish();
});

test('state notices retain one durable identity while refreshing queued facts and reject conflicting ownership', async () => {
  const f = fixture();
  f.agent.status = 'running';
  const first = await f.inbox.enqueueTaskReply({ threadId: 'main', signal: taskSignal });
  const duplicate = await f.inbox.enqueueTaskReply({ threadId: 'main', signal: structuredClone(taskSignal) });
  assert.equal(first.messageId, duplicate.messageId);
  assert.equal(f.state().requests.length, 1);
  const refreshedSignal = { ...taskSignal, title: '整理最新资料', status: 'waiting' };
  const refreshed = await f.inbox.enqueueTaskReply({ threadId: 'main', signal: refreshedSignal });
  assert.equal(refreshed.messageId, first.messageId);
  assert.deepEqual(refreshed.taskReply, refreshedSignal);
  assert.ok(refreshed.message.content[0].text.endsWith(JSON.stringify(refreshedSignal)));
  await assert.rejects(f.inbox.enqueueTaskReply({ threadId: 'main', signal: { ...taskSignal, taskId: 'other-task' } }), /回复标识冲突/);
  await assert.rejects(f.inbox.enqueueTaskReply({ threadId: 'other', signal: taskSignal }), /回复标识冲突/);
  f.agent.status = 'idle';
  await f.inbox.settle('main');
  await f.finish();
  await f.inbox.enqueueTaskReply({ threadId: 'main', signal: taskSignal });
  await f.inbox.settle('main');
  assert.equal(f.sent.length, 1);
  assert.equal(f.state().requests[0].status, 'processed');
  assert.deepEqual(await f.inbox.state('main'), []);
});

test('revalidation suppresses a stale queued notice without dispatching or exposing a user bubble', async () => {
  const checked = [], f = fixture({}, { beforeDispatch: row => { checked.push(row.taskReply); return false; } });
  f.agent.status = 'running';
  await f.inbox.enqueueTaskReply({ threadId: 'main', signal: taskSignal });
  f.agent.status = 'idle';
  await f.inbox.settle('main');
  assert.deepEqual(checked, [taskSignal]);
  assert.equal(f.sent.length, 0);
  assert.equal(f.state().requests[0].status, 'processed');
  assert.equal(f.state().requests[0].suppressed, true);
  assert.deepEqual(await f.inbox.state('main'), []);
});

test('result notices refresh display facts, yield to humans and keep one durable result identity', async () => {
  const f = fixture(); f.agent.status = 'running';
  const signal = { ...taskSignal, title: 'Old title', status: 'running' };
  const first = await f.inbox.enqueueTaskReply({ threadId: 'main', signal });
  await f.inbox.enqueueTaskReply({ threadId: 'main', signal: { ...signal, title: 'Current title', status: 'completed' } });
  await assert.rejects(f.inbox.enqueueTaskReply({ threadId: 'main', signal: { ...signal, resultVersion: 3 } }), /冲突/);
  await f.inbox.enqueue({ text: '先聊别的', requestId: 'human-priority' });
  f.agent.status = 'idle'; await f.inbox.settle('main');
  assert.equal(f.sent[0].source.kind, 'user'); await f.finish();
  assert.equal(f.sent[1].id, first.messageId); assert.equal(f.sent[1].source.replyKind, signal.kind);
  assert.match(f.sent[1].content[0].text, /"title":"Current title"/);
  assert.deepEqual((await f.inbox.state('main')).map(row => row.requestId), ['human-priority']);
});

test('a delayed retry cannot replay a newer result expression that has already settled', async () => {
  let unavailable = true, f;
  f = fixture({}, { getAgent: () => unavailable ? undefined : f.agent, ensureSession: async () => {
    if (unavailable) throw new Error('session startup unavailable');
    return f.agent;
  } });
  const signal = { ...taskSignal, eventKey: 'result:startup' };
  await f.inbox.enqueueTaskReply({ threadId: 'main', signal }); await f.inbox.settle('main');
  const original = structuredClone(f.state().requests[0]);
  assert.equal(original.status, 'failed'); unavailable = false;
  await f.inbox.enqueueTaskReply({ threadId: 'main', signal, retry: true, retryMessageId: original.messageId });
  await f.inbox.settle('main'); await f.finish();
  const restored = structuredClone(f.state().requests[0]);
  assert.equal(restored.status, 'processed'); assert.notEqual(restored.messageId, original.messageId);
  await f.inbox.enqueueTaskReply({ threadId: 'main', signal, retry: true, retryMessageId: original.messageId });
  await f.inbox.settle('main');
  assert.equal(f.sent.length, 1); assert.equal(f.state().requests[0].messageId, restored.messageId);
  assert.equal(f.state().requests[0].attempt, 2);
});
