import test from 'node:test';
import assert from 'node:assert/strict';
import { executionSessionProjection, findExecutionSessionOwner, superagentSessionInventory, attachExecutionSession } from '../src/execution-session.mjs';
import { executionSessionNavigation, openExecutionSession } from '../client/execution-session-navigation.mjs';
import { readExecutionResource } from '../../link/client/resource-state.mjs';

function fixture() {
  const task = { id: 'task-a', title: 'A 的任务', ownerHostId: 'host-a', status: 'running', mandate: {
    project: { path: '/b/project', deviceId: 'b' }, execution: { deviceId: 'b', hostId: 'host-b', authorizationId: 'auth-b' } } };
  const assignment = { id: 'assignment', taskId: task.id, fence: 1 };
  const run = { id: 'run-a', fence: 1, sessionId: 'same-session', state: 'running' };
  const remote = { ...task.mandate.execution, runId: run.id, executionId: 'execution-b', sessionId: run.sessionId,
    phase: 'running', sessionOwned: true, available: true, observed: { phase: 'running' }, observedAt: '2026-11-15T01:00:00Z' };
  const database = { ownerHostId: () => 'host-a', getTask: () => task, listTasks: () => [task],
    assignments: () => [assignment], runs: () => [run], remoteExecution: () => remote,
    runsForSession: id => id === run.sessionId ? [{ ...run, assignmentId: assignment.id }] : [],
    getAssignment: () => assignment,
    listSessionRoles: () => [], executionProjections: () => [] };
  return { task, assignment, run, remote, database };
}

test('A projects B execution identity without using A same-name session, role, child or workspace', async () => {
  const f = fixture();
  const projection = executionSessionProjection(f.database, f.task.id);
  assert.equal(projection.sessionId, 'same-session');
  assert.equal(projection.hostId, 'host-b'); assert.equal(projection.ownerHostId, 'host-a');
  assert.equal(projection.executionId, 'execution-b'); assert.equal(projection.promptable, false);
  assert.equal(projection.remote, true); assert.equal(projection.available, true);
  assert.equal(projection.observed, true);
  f.remote.available = false;
  assert.equal(executionSessionProjection(f.database, f.task.id).observed, false, 'retained B snapshot is not a current observation');
  assert.equal(findExecutionSessionOwner(f.database, 'same-session'), null);
  const inventory = superagentSessionInventory({ state: {}, database: f.database,
    records: [{ header: { id: 'same-session' } }, { header: { id: 'local-child', origin: 'subagent', parentSession: 'same-session' } }] });
  assert.deepEqual(inventory.ownedSessionIds, []);
  assert.equal(inventory.sessions.length, 1); assert.equal(inventory.sessions[0].remote, true);
  await assert.rejects(attachExecutionSession({ workspaceRegistry: { resolveByPath: () => assert.fail('must not resolve B path on A') } }, {}, f), /远端执行会话/);
});

test('prepared remote tasks retain their location before a session or first observation exists', () => {
  const f = fixture(); f.database.remoteExecution = () => null; f.database.runs = () => [];
  const projection = executionSessionProjection(f.database, f.task.id);
  assert.equal(projection.remote, true); assert.equal(projection.available, false);
  assert.equal(projection.deviceId, 'b'); assert.equal(projection.sessionId, null);
  assert.equal(projection.phase, 'prepared'); assert.equal(projection.promptable, false);
  f.database.assignments = () => [];
  assert.equal(executionSessionProjection(f.database, f.task.id).deviceId, 'b');
});

test('remote navigation reads the exact readonly session through the current paired workbench and returns to its task', async t => {
  const f = fixture(), calls = [], originalLocation = globalThis.location, originalDocument = globalThis.document;
  globalThis.location = { origin: 'http://127.0.0.1:17880' };
  globalThis.document = { baseURI: 'http://127.0.0.1:17880/link/workbench/' };
  globalThis.__DSH_LINK_RESOURCES__ = true;
  t.after(() => { if (originalLocation === undefined) delete globalThis.location; else globalThis.location = originalLocation; });
  t.after(() => { if (originalDocument === undefined) delete globalThis.document; else globalThis.document = originalDocument; });
  t.after(() => { delete globalThis.__DSH_LINK_RESOURCES__; executionSessionNavigation.close(); });
  const response = { hostId: 'host-b', sessionId: 'same-session', messages: [{ id: '1', role: 'assistant', text: 'from B' }] };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url.pathname, JSON.parse(options.body)]); return Response.json(response);
  });
  const ctx = { sessions: { refresh: () => assert.fail('must not refresh A catalog') },
    uiWorkspace: { openSession: () => assert.fail('must not open A same-name session') } };
  let returned = false;
  await openExecutionSession(ctx, executionSessionProjection(f.database, f.task.id), { onReturn: () => { returned = true; } });
  const opened = executionSessionNavigation.getSnapshot();
  assert.deepEqual(await readExecutionResource(opened), response);
  assert.deepEqual(calls, [['/link/workbench/api/group-resources', { action: 'executionSession', deviceId: 'b', hostId: 'host-b', authorizationId: 'auth-b',
    ownerHostId: 'host-a', taskId: 'task-a', executionId: 'execution-b', sessionId: 'same-session', native: false, parentOrigin: location.origin }]]);
  opened.onReturn(); assert.equal(returned, true);
  response.hostId = 'host-a';
  await assert.rejects(readExecutionResource(opened), /不匹配的会话记录/);
});
