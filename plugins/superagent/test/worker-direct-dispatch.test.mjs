import { SessionDataProvider, enterSession } from '../../shared/test/session-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAssistantStore } from '../src/store.mjs';
import { createOrchestrationRuntime } from '../src/orchestration-runtime.mjs';
import { readAssessmentPolicy } from '../src/assessment-policy.mjs';
import { installRoleHost, loadRolePackage } from './role-host-fixture.mjs';

const loadHost = name => loadRolePackage('core/agent-loop', name);
const { Context } = await loadHost('@deepseek-ai/cordis');
const { createScope } = await loadHost('@deepseek-ai/dsh-scope');
// Keep execution/transcript controls local while composing the real upstream role services.
async function installExecutionRoleHost(t, ctx) {
  const host = new Context();
  await host.plugin(SessionDataProvider);
  t.after(() => host.fiber.dispose());
  for (const name of ['session-store', 'session-projection', 'system-prompt', 'tools', 'agent'])
    await host.plugin((await loadHost(`@deepseek-ai/dsh-${name}`)).default);
  await host.plugin(await loadRolePackage('core/tool-registry-native', '@deepseek-ai/dsh-tool-registry-native'));
  await installRoleHost(host);
  for (const name of ['agentPresets', 'permissionPresets', 'sandboxPolicy', 'approval']) ctx[name] = host[name];
  ctx.on ??= (...args) => host.on(...args);
  ctx.agents.turnBoundaryOf = session => host.agents.turnBoundaryOf(session);
  const create = ctx.agents.create;
  ctx.agents.create = input => create({ ...input, setup: async (fixture, agent) => {
    const scope = createScope(host, {});
    t.after(() => scope.dispose());
    const snapshotEvents = agent.session?.snapshotEvents;
    agent.id ??= input.sessionId;
    agent.session = enterSession(host, agent.id, { meta: input.meta });
    if (snapshotEvents) agent.session.snapshotEvents = snapshotEvents;
    agent.model ??= { current: () => null, select() {} };
    fixture.tools.getAll = value => host.get('tools').getAll(value);
    agent.ctx = scope.ctx.extend({ ...fixture, get: name => fixture.get?.(name) ?? scope.ctx.get(name) });
    await input.setup(agent.ctx, agent);
  } });
}

test('production runtime dispatches Worker files without backup or rollback service', async t => {
  const root = await mkdtemp(join(tmpdir(), 'benchgo-checkpoint-executor-'));
  const store = await createAssistantStore({ dataDirectory: root });
  let runtime, file, active;
  const transcript = [];
  t.after(async () => { await runtime?.stop(); await store.close(); await rm(root, { recursive: true, force: true }); });
  await store.updateConfig({ workerModels: [{ providerId: 'provider', modelId: 'opaque' }] });
  const db = store.orchestration, policy = await readAssessmentPolicy(store);
  db.createThread({ id: 'thread', source: { type: 'desktop', id: 'owner' } });
  const task = db.createTask({ threadId: 'thread', target: 'create artifact', mandate: { source: { channel: 'desktop', sessionId: 'owner', messageId: 'source' }, actorId: 'desktop-owner', admission: 'desktop-approved-delegation', policyVersion: policy.desktopVersion, controlledActions: 'require-current-policy-and-harness-approval' } });
  db.createAssignment(task.id, { model: { providerId: 'provider', modelId: 'opaque' } });
  const ctx = {
    on() { return () => {}; },
    llm: { prepareCall: async () => {} },
    sessionQuery: { readSession: async () => ({ events: structuredClone(transcript) }) },
    agents: {
      get: () => active,
      create: async input => {
        const handlers = new Map(), tools = new Map(); file = join(input.meta.cwd, 'artifact.txt');
        const agent = { id: input.sessionId, session: { snapshotEvents: () => structuredClone(transcript) }, followup(message) {
          transcript.push({ seq: transcript.length, type: 'turn/start', data: { turn: 1 } });
          handlers.get('agent/status')({ status: 'running' });
          void handlers.get('agent/pre-step')({ turn: 1, messages: [message] }, async () => ({ kind: 'enter', messages: [] }))
            .then(() => handlers.get('tools/pre-execute')({ name: 'opaque/write-tool', agent }, () => writeFile(file, 'agent content')))
            .then(async () => {
              assert.equal(await readFile(file, 'utf8'), 'agent content');
              transcript.push({ seq: transcript.length, type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: 'Created artifact' }] } } });
              transcript.push({ seq: transcript.length, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
            }).then(() => handlers.get('agent/status')({ status: 'idle' }), error => handlers.get('agent/error')({ error }));
        } };
        await input.setup({ tools: { register(tool) { tools.set(tool.name, tool); } }, systemPrompt: { section() {}, context() {} }, get: () => undefined, on: (name, handler) => { handlers.set(name, handler); } }, agent);
        active = agent;
        return { agent, dispose: async () => { active = undefined; } };
      },
    },
  };
  await installExecutionRoleHost(t, ctx);
  runtime = createOrchestrationRuntime({ ctx, store,
    notifyTaskResult: async notice => {
      assert.equal(db.getTask(task.id).status, 'completed');
      assert.equal(notice.taskId, task.id);
      assert.equal(notice.payload.source.sessionId, 'owner');
      assert.equal(notice.payload.text, undefined);
      assert.equal(notice.payload.publication, undefined);
      assert.equal(db.results(task.id).at(-1).summary, 'Created artifact');
      return { status: 'accepted', messageId: `inbox:${notice.uniqueKey}` };
    },
    deliverDesktop: async () => assert.fail('Worker results use Router inbox, not desktop delivery') });
  for (let count = 0; count < 100 && db.getTask(task.id).status !== 'completed'; count++) { await runtime.tick(); await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.equal(db.getTask(task.id).status, 'completed');
  await runtime.tick();
  assert.deepEqual(db.deliveries(task.id), []);
  assert.equal(db.results(task.id).at(-1).notification.state, 'notified');
  assert.equal(await readFile(file, 'utf8'), 'agent content');
  assert.equal(runtime.checkpoints, undefined);
  await assert.rejects(readFile(join(store.paths.workspace, 'checkpoints', 'HEAD')), { code: 'ENOENT' });
});
