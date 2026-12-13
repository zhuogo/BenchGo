import test from 'node:test';
import assert from 'node:assert/strict';
import { privateRouterSessionIds, sidebarPrivateSessionIds, superagentSessionInventory, readSessionOwnership } from '../src/execution-session.mjs';

test('private Router identities include historical and deleted side chats while preserving channels and unrelated Workers', () => {
 const state = { mainSessionId: 'main', threads: [
   { id: 'side', sessionId: 'side', archived: true },
   { id: 'im', sessionId: 'im', sourceKey: 'channel:real', source: { channel: 'feishu' } },
 ], sessionLineage: { main: ['old-main', 'main'], side: ['old-side', 'side'], deleted: ['deleted-side'], im: ['old-im', 'im'] } };
 assert.deepEqual(new Set(privateRouterSessionIds(state)), new Set(['main', 'side', 'old-main', 'old-side', 'deleted-side']));
 assert.deepEqual(privateRouterSessionIds({}), []);
});

function inventoryFixture() {
 const state = { mainSessionId: 'main', threads: [{ id: 'im', sessionId: 'im', sourceKey: 'channel' }, { id: 'side', sessionId: 'side', archived: true }], sessionLineage: { main: ['old-main'], deleted: ['deleted-side'] } };
 const task = { id: 't', title: 'Task', status: 'running', mandate: {} };
 const assignment = { id: 'a', taskId: task.id, owner: 'owner', fence: 2, state: 'claimed', leaseUntil: 200 };
 const run = { id: 'r', assignmentId: assignment.id, sessionId: 'worker', owner: 'owner', fence: 2, state: 'running' };
 const historical = { id: 'old-r', assignmentId: assignment.id, sessionId: 'old-worker', owner: 'old', fence: 1, state: 'uncertain' };
 const roles = [{ sessionId: 'forgotten-router', role: 'router', threadId: 'deleted', status: 'blocked' },
   { sessionId: 'child', role: 'child-worker', taskId: 't', assignmentId: 'a', runId: 'r', parentSessionId: 'worker' }];
 const projections = [{ sessionId: 'projected-only', rootSessionId: 'worker', parentSessionId: 'worker', taskId: 't', assignmentId: 'a', runId: 'r' }];
 const database = { listTasks: () => [task], assignments: () => [assignment], runs: () => [historical, run], listSessionRoles: () => roles, executionProjections: () => projections,
   getTask: () => task, getAssignment: () => assignment,
   runsForSession: id => [historical, run].filter(row => row.sessionId === id),
   getExecutionProjection: id => projections.find(row => row.sessionId === id),
   getSessionRole: id => roles.find(row => row.sessionId === id) };
 const records = [
   { id: 'grandchild', origin: 'subagent', parentSession: 'child' },
   { id: 'child', origin: 'subagent', parentSession: 'worker' },
   { id: 'legacy-child', origin: 'subagent', parentSession: 'old-worker' },
   { id: 'router-child', origin: 'subagent', parentSession: 'old-main' },
   { id: 'ordinary-fork', parentSession: 'worker' },
   { id: 'ordinary-subagent', origin: 'subagent', parentSession: 'ordinary' },
   { id: 'ordinary', title: 'SuperAgent Worker', cwd: '/same/project' },
   { id: 'worker' }, { id: 'old-worker' },
 ].map(header => ({ header, persisted: true, live: false }));
 const gate = { taskId: 't', assignmentId: 'a', runId: 'r', sessionId: 'worker', owner: 'owner', fence: 2 };
 const agents = { get: id => id === 'worker' ? { ctx: { get: () => gate } } : undefined };
 return { state, database, records, agents, now: 100, task, assignment, run, gate, roles, projections };
}

test('sidebar hides Router surfaces while exposing original Worker and official subagent sessions', () => {
 const f = inventoryFixture(), result = superagentSessionInventory(f);
 assert.deepEqual(new Set(result.privateSessionIds), new Set(['main', 'im', 'side', 'old-main', 'deleted-side', 'forgotten-router']));
 assert.deepEqual(new Set(result.sessions.map(row => row.sessionId)), new Set(['worker', 'old-worker', 'child', 'grandchild', 'legacy-child']));
 assert.equal(result.sessions.find(row => row.sessionId === 'worker').promptable, true);
 assert.equal(result.sessions.find(row => row.sessionId === 'child').parentSessionId, 'worker');
 assert.equal(result.sessions.find(row => row.sessionId === 'grandchild').parentSessionId, 'child');
 assert.equal(result.sessions.find(row => row.sessionId === 'child').role, 'child-worker');
 assert.equal(result.sessions.find(row => row.sessionId === 'child').promptable, true);
 assert.equal(result.sessions.find(row => row.sessionId === 'old-worker').promptable, true);
 assert.deepEqual(privateRouterSessionIds(f.state), ['main', 'side', 'old-main', 'deleted-side'], 'history-search scope does not gain Workers or channels');
});

test('sidebar and task detail preserve ownership without listing the task database', () => {
 const f = inventoryFixture(), all = superagentSessionInventory(f);
 assert.deepEqual(sidebarPrivateSessionIds(f.state, { listSessionRoles: f.database.listSessionRoles }), all.privateSessionIds);
 f.database.listTasks = () => assert.fail('task detail must use the requested task');
 assert.deepEqual(superagentSessionInventory({ ...f, taskId: 't' }).sessions, all.sessions);
});

for (const boundary of ['expired', 'fence', 'owner', 'unclaimed', 'completed', 'stopped', 'missing-agent', 'wrong-gate']) test(`official session retains input admission at ${boundary}`, () => {
 const f = inventoryFixture();
 if (boundary === 'expired') f.assignment.leaseUntil = 100;
 if (boundary === 'fence') f.run.fence = 1;
 if (boundary === 'owner') f.gate.owner = 'stale';
 if (boundary === 'unclaimed') f.assignment.state = 'uncertain';
 if (boundary === 'completed') f.task.status = 'completed';
 if (boundary === 'stopped') f.task.executionControl = { stopRequested: true };
 if (boundary === 'missing-agent') f.agents.get = () => undefined;
 if (boundary === 'wrong-gate') f.gate.runId = 'foreign';
 const row = superagentSessionInventory(f).sessions.find(row => row.sessionId === 'worker');
 assert.equal(row.promptable, true); assert.equal(row.reason, undefined);
});

test('a paused but live leased Worker can receive input without granting execution continuation', () => {
 const f = inventoryFixture(); f.task.executionControl = { paused: true };
 assert.equal(superagentSessionInventory(f).sessions.find(row => row.sessionId === 'worker').promptable, true);
});

test('conflicting role or execution projection cannot relabel a foreign child into a Task', () => {
 const f = inventoryFixture();
 f.roles.find(row => row.sessionId === 'child').runId = 'foreign';
 f.projections.push({ sessionId: 'legacy-child', parentSessionId: 'old-worker', runId: 'foreign' });
 const result = superagentSessionInventory(f);
 assert.ok(result.ownedSessionIds.includes('child'));
 assert.ok(!result.sessions.some(row => ['child', 'grandchild', 'legacy-child'].includes(row.sessionId)));
});

for (const sessionId of ['grandchild', 'legacy-child', 'router-child', 'projected-only', 'forgotten-router']) test(`cold sessionRole shares private ownership metadata for ${sessionId}`, async () => {
 const f = inventoryFixture();
 const { role } = await readRole(f, sessionId);
 assert.equal(role.sessionId, sessionId);
 assert.ok(['router', 'worker', 'child-worker'].includes(role.role));
 if (['grandchild', 'legacy-child'].includes(sessionId)) {
   assert.equal(role.role, 'child-worker'); assert.equal(role.taskId, 't');
   assert.equal(role.parentSessionId, sessionId === 'grandchild' ? 'child' : 'old-worker');
   assert.equal(role.status, 'ready'); assert.equal(role.actual, null);
 } else if (sessionId === 'projected-only') {
   assert.equal(role.role, 'child-worker'); assert.equal(role.taskId, 't');
   assert.equal(role.parentSessionId, 'worker'); assert.equal(role.status, 'blocked');
   assert.match(role.reason.message, /目录记录/);
 } else if (sessionId === 'router-child') {
   assert.equal(role.role, 'child-worker'); assert.equal(role.status, 'ready'); assert.equal(role.actual, null);
 } else {
   assert.equal(role.role, 'router'); assert.equal(role.threadId, sessionId === 'router-child' ? 'main' : 'deleted');
   assert.equal(role.status, 'blocked');
 }
});

test('historical Router descendants resolve to their original internal thread through arbitrary official depth', async () => {
 const f = inventoryFixture();
 f.records.unshift({ header: { id: 'router-grandchild', origin: 'subagent', parentSession: 'router-child' }, persisted: true });
 const { role } = await readRole(f, 'router-grandchild');
 assert.equal(role.role, 'child-worker'); assert.equal(role.status, 'ready'); assert.equal(role.actual, null);
});

for (const sessionId of ['ordinary-fork', 'ordinary', 'ordinary-subagent']) test(`metadata role fallback keeps ${sessionId} ordinary`, async () => {
 const f = inventoryFixture();
 const { role, cacheable } = await readRole(f, sessionId);
 assert.equal(role, null);
 assert.equal(cacheable, sessionId !== 'ordinary-subagent');
});

function readRole(f, sessionId, readHeader = id => f.records.find(row => row.header.id === id)?.header) {
 const rejectListing = () => assert.fail('one session must never enumerate tasks, roles or projections');
 const orchestration = { ...f.database, listTasks: rejectListing, listSessionRoles: rejectListing, executionProjections: rejectListing };
 return readSessionOwnership({ store: { orchestration, getState: async () => f.state }, sessionId, readHeader });
}

test('ordinary lookup reads only its own header regardless of the size of session history', async () => {
 const f = inventoryFixture();
 for (const size of [500, 5000]) {
   const headers = new Map(Array.from({ length: size }, (_, index) => [String(index), { id: String(index) }]));
   const reads = [];
   const result = await readRole(f, '10', id => { reads.push(id); return headers.get(id); });
   assert.deepEqual(result, { role: null, cacheable: true });
   assert.deepEqual(reads, ['10']);
 }
 assert.deepEqual(await readRole(f, 'missing'), { role: null, cacheable: false });
});
