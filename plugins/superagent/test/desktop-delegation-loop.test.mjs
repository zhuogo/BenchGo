import { SessionDataProvider } from '../../shared/test/session-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAssistantEngine } from '../src/engine.mjs';
import { createAssistantOrchestrationStore } from '../src/orchestration-store.mjs';
import { createDesktopDelegationService } from '../src/desktop-delegation-service.mjs';
import { createAssignmentExecutor } from '../src/assignment-executor.mjs';
import { createAssistantAssignmentWorker } from '../src/assignment-worker.mjs';
import { validateTaskMandate } from '../src/assessment-policy.mjs';
import { commitWorkerResult } from '../src/result-commit.mjs';
import { createAssistantDeviceStatus } from '../src/device-status.mjs';
import { createRouterTools } from '../src/router-tools.mjs';
import { installRoleHost } from './role-host-fixture.mjs';

const requireHarness = createRequire(new URL('../../../deepseek-harness/packages/core/agent-loop/package.json', import.meta.url));
const load = name => import(pathToFileURL(requireHarness.resolve(name)).href);
const loadPackage = (directory, name) => import(pathToFileURL(createRequire(new URL(`../../../deepseek-harness/packages/${directory}/package.json`, import.meta.url)).resolve(name)).href);
const { Context } = await load('@deepseek-ai/cordis');
const { default: LlmRuntime, LlmAdapter } = await load('@deepseek-ai/dsh-llm');
const modules = await Promise.all(['@deepseek-ai/dsh-session-store', '@deepseek-ai/dsh-session-projection', '@deepseek-ai/dsh-system-prompt', '@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-agent', '@deepseek-ai/dsh-agent-loop'].map(load));
const { default: Compaction } = await loadPackage('compaction/compaction-basic', '@deepseek-ai/dsh-compaction-basic');
const { default: TokenMeter } = await loadPackage('llm/token-meter', '@deepseek-ai/dsh-token-meter');
const NativeToolRegistry = await loadPackage('core/tool-registry-native', '@deepseek-ai/dsh-tool-registry-native');

const text = value => [{ type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text: value }, { type: 'block-end', index: 0, block: { type: 'text', text: value } },
  { type: 'finish', reason: { kind: 'stop' } }];
const call = (id, name, args = {}) => [{ type: 'block-start', index: 0, blockType: 'tool-call' },
  { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: JSON.stringify(args) } },
  { type: 'finish', reason: { kind: 'tool-calls' } }];
const lastToolResult = request => request.messages.findLast(message => message.role === 'tool');
const resultText = message => (message?.content || []).filter(block => block.type === 'text').map(block => block.text).join('\n');
const historyMarker = 'previous-Hong-Kong-inspection-marker';

/** Scripted Router decisions validate the real official tool loop, not language accuracy. */
async function fixture(t, { mode, proposal, waitForSsh }) {
  const ctx = new Context();
  await ctx.plugin(SessionDataProvider);
  await ctx.plugin(LlmRuntime);
  for (let index = 0; index < modules.length; index++) await ctx.plugin(modules[index].default);
  await ctx.plugin(TokenMeter);
  await ctx.plugin(NativeToolRegistry);
  await installRoleHost(ctx);
  const database = createAssistantOrchestrationStore({ filename: ':memory:' });
  let state = { revision: 0, mainSessionId: null, threads: [], tasks: [] };
  const routerModel = { providerId: 'fixture', modelId: 'Router/opaque' };
  const workerModel = { providerId: 'fixture', modelId: 'Worker/opaque' };
  const config = { revision: 1, models: [routerModel], workerModels: [workerModel],
    auxiliary: { models: [{ providerId: 'fixture', modelId: 'Auxiliary/opaque' }], capabilities: ['review'] } };
  const policy = { desktopVersion: 'delegation-loop-policy', projects: [], model: routerModel,
    models: config.models, workerModels: config.workerModels, routingConfig: config };
  let workspacePath;
  if (mode === 'workspace') {
    const directory = await mkdtemp(join(tmpdir(), 'benchgo-workspace-loop-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    workspacePath = join(directory, 'new-workspace');
    ctx.provide('benchgo', { directory });
    ctx.provide('workspaceRegistry', { list: () => policy.projects, async create(path) {
      const project = { id: 'actual-project', path, title: 'new-workspace' };
      policy.projects.push(project);
      return project;
    } });
  }
  const store = { paths: { workspace: process.cwd() }, orchestration: database,
    getState: async () => structuredClone(state),
    updateState: async (patch, { revision }) => {
      assert.equal(revision, state.revision);
      state = { ...state, ...structuredClone(patch), revision: revision + 1 };
      return state;
    },
    getConfig: async () => structuredClone(config),
    memory: { forgottenRevision: () => 0, redactForgottenContext: value => value }, ledger: { append: () => ({}) }, getSessionContext: async () => ({ documents: [{ name: 'IDENTITY.md', content: 'Be concise.' }, { name: 'USER.md', content: '' }], memories: [] }) };
  ctx.provide('sessionQuery', { listSessions: async () => ctx.sessions.list().map(session => ({ header: session.header })),
    readSession: async id => ({ events: ctx.sessions.get(id).snapshotEvents() }) });
  let linkReads = 0, activeQuery = false, routerSteps = 0;
  const requests = [], dispatched = [];
  const sshCommands = [];
  ctx.provide('benchgoLink', { ...(mode === 'ssh' ? {
    devices: async () => ({ devices: [{ id: 'xiangyang', name: '襄阳', status: 'offline', sshManaged: true, sshStatus: 'connected' }] }),
    sshTarget: async ({ deviceId }) => {
      assert.equal(deviceId, 'xiangyang');
      return { host: 'example.com', port: 22, username: 'operator', fingerprint: 'ssh-key', revision: 'registered' };
    },
    sshCommand: async input => {
      sshCommands.push(input);
      input.signal.throwIfAborted();
      await waitForSsh?.();
      return { status: 'completed', code: 0, stdout: 'benchgo fixture version' };
    },
  } : {}), status: () => {
    linkReads++;
    return { enabled: true, devices: [{ id: 'phone', name: '测试手机', deviceType: 'mobile', lastSeenAt: 123 }], pending: [] };
  } });
  const devices = createAssistantDeviceStatus({ ctx, store });
  const delegation = createDesktopDelegationService({ ctx, store, readPolicy: async () => structuredClone(policy) });
  class Adapter extends LlmAdapter {
    async resolveModel(provider, model) { return { provider, id: model, name: model, context: { contextWindow: 131072 } }; }
    async *stream(request) {
      requests.push(request);
      if (mode === 'ssh' && request.model === workerModel.modelId) {
        assert.ok(request.tools.some(tool => tool.name === 'assistant_server_ssh'));
        const result = lastToolResult(request);
        if (!result) yield* call('ssh-worker-command', 'assistant_server_ssh', { command: 'benchgo version' });
        else {
          assert.equal(result.isError, false, JSON.stringify(result));
          assert.match(resultText(result), /benchgo fixture version/);
          yield* text('已核襄阳版本。');
        }
        return;
      }
      assert.equal(request.model, routerModel.modelId, 'admission must not request an auxiliary review or Worker generation');
      if (!activeQuery) { yield* text(`已记录香港服务器只读巡检的上下文，${historyMarker}`); return; }
      routerSteps++;
      if (mode === 'ssh') {
        assert.match(JSON.stringify(request), /assistant_delegate with sshDeviceId/);
        if (routerSteps === 1) yield* call('find-ssh-target', 'assistant_server_ssh');
        else if (routerSteps === 2) {
          const result = lastToolResult(request);
          assert.equal(result.isError, false, JSON.stringify(result));
          yield* call('delegate-ssh', 'assistant_delegate', { ...proposal, sshDeviceId: JSON.parse(resultText(result)).devices[0].id });
        } else if (routerSteps === 3) {
          assert.equal(lastToolResult(request).isError, false, JSON.stringify(lastToolResult(request)));
          assert.deepEqual(sshCommands, []);
          yield* text('已安排检查襄阳。');
        } else yield* text('可以继续聊。');
        return;
      }
      if (mode === 'workspace') {
        assert.ok(request.tools.some(tool => tool.name === 'assistant_workspace'));
        if (routerSteps === 1) {
          yield* call('create-workspace', 'assistant_workspace', { operation: 'ensure', deviceId: 'local', path: workspacePath, createDirectory: true });
        } else if (routerSteps === 2) {
          const result = lastToolResult(request);
          assert.equal(result.isError, false, JSON.stringify(result));
          assert.equal(database.listTasks().length, 0);
          const { project, deviceId } = JSON.parse(resultText(result));
          yield* call('delegate-workspace', 'assistant_delegate', { ...proposal, deviceId, projectId: project.id, projectPath: project.path });
        } else {
          assert.equal(lastToolResult(request).isError, false, JSON.stringify(lastToolResult(request)));
          yield* text('工作区已就绪，已开始任务。');
        }
        return;
      }
      if (routerSteps === 1) {
        assert.ok(request.tools.some(tool => tool.name === 'assistant_device_status'));
        assert.match(JSON.stringify(request.messages), new RegExp(historyMarker), 'the Router retains its actual earlier conversation');
        yield* mode === 'direct'
          ? call('device-read', 'assistant_device_status')
          : call('delegate', 'assistant_delegate', proposal);
      } else if (routerSteps === 2) {
        const result = lastToolResult(request);
        assert.equal(result?.isError, false, JSON.stringify(result));
        if (mode === 'direct') {
          const facts = JSON.parse(resultText(result));
          assert.equal(facts.available, true);
          assert.equal(facts.devices[0].id, 'phone');
          assert.equal(facts.liveConnections, 'unknown');
          assert.equal(database.listTasks().length, 0);
          yield* text('Link 有一台已授权手机，当前实时在线状态未知。');
        } else {
          assert.equal(database.listTasks().length, 1);
          yield* text('已安排你要求的只读巡检，结果回来后告诉你。');
        }
      } else throw new Error(`Unexpected scripted Router step ${routerSteps}`);
    }
  }
  ctx.llm.registerAdapter(['fixture'], new Adapter());
  const engine = await createAssistantEngine({ ctx, store, compactionPlugin: Compaction, appendChatRecord: modules[0].appendPluginRecord,
    setupTools(scope, options) {
      if (['workspace', 'ssh'].includes(mode)) return createRouterTools({ ctx, store, database, shutdown: new AbortController(),
        goals: { goals: () => [] }, desktopDelegation: delegation })(scope, options);
      const { agent, threadId } = options;
      const register = (name, description, properties, required, execute) => scope.tools.register({
        name, description, parameters: { type: 'object', properties, required },
        output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        execute: async (args, exec) => { dispatched.push({ name, sessionId: exec.agent.id }); return execute(args, exec); },
      });
      register('assistant_device_status', 'Read Link authorized devices and recorded access times. Live connections are unknown.', {}, [],
        (_args, exec) => devices({ agent: exec.agent, ownerAgent: agent, threadId }));
      register('assistant_delegate', 'Delegate work selected by this Router within the current human request and conversation context.',
        { title: { type: 'string' }, text: { type: 'string' }, acceptance: { type: 'string' }, requestId: { type: 'string' } },
        ['text', 'acceptance', 'requestId'], (args, exec) => delegation.delegate(args, exec, { ownerAgent: agent, threadId }));
    } });
  t.after(async () => { await engine.dispose(); await ctx.fiber.dispose(); database.close(); });
  const agent = await engine.ensureSession();
  const errors = [];
  ctx.on('agent/error', ({ error }) => errors.push(error?.stack ?? String(error)));
  const send = async (text, requestId) => {
    await engine.send({ text, requestId });
    const signal = AbortSignal.timeout(5000);
    for (;;) {
      const request = (await store.getState()).requests?.find(row => row.requestId === requestId);
      if (request?.status === 'processed') break;
      assert.ok(!['failed', 'cancelled', 'uncertain'].includes(request?.status), JSON.stringify({ request, errors }));
      await delay(10, undefined, { signal });
    }
  };
  await send(`之前的香港服务器只读巡检尚未取得结果，连接资料仍在原项目。${historyMarker}`, 'historical-inspection');
  assert.equal(requests.length, 1);
  activeQuery = true;
  return { ctx, send, agent, database, requests, dispatched, routerModel, workerModel, workspacePath, policy, sshCommands,
    linkReads: () => linkReads, routerSteps: () => routerSteps };
}

test('Router accepts an SSH Task for an offline workbench and its Worker runs the bound command', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'benchgo-ssh-worker-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const started = Promise.withResolvers();
  const finished = Promise.withResolvers();
  const f = await fixture(t, { mode: 'ssh', proposal: { title: '襄阳版本核实', text: '通过已登记的 SSH 核实襄阳服务器的 BenchGo 版本' },
    waitForSsh() { started.resolve(); return finished.promise; } });
  await f.send('襄阳工作台连不上，用 SSH 查一下 BenchGo 版本', 'xiangyang-maintenance');
  const [task] = f.database.listTasks();
  assert.equal(task.mandate.ssh.deviceId, 'xiangyang');
  assert.equal(task.mandate.execution, undefined);
  assert.equal(f.routerSteps(), 3);
  assert.equal(f.agent.session.snapshotEvents().findLast(event => event.type === 'turn/end')?.data.reason.kind, 'completed');
  assert.deepEqual(f.sshCommands, []);
  const readPolicy = async () => f.policy;
  const execute = createAssignmentExecutor({ ctx: f.ctx, database: f.database, workspaceRoot: directory, readPolicy });
  const worker = createAssistantAssignmentWorker({ database: f.database, readPolicy, validateMandate: validateTaskMandate, execute,
    onResult: (result, { assignment }) => commitWorkerResult({ database: f.database, task, result, assignment, uniqueKey: 'ssh-result' }) });
  const executing = worker.runOnce();
  try {
    await Promise.race([started.promise, executing.then(result => assert.fail(JSON.stringify(result)))]);
    await f.send('还有个别的问题，我能继续问吗？', 'another-question');
    assert.equal(f.database.getTask(task.id).status, 'running');
  } finally {
    finished.resolve();
    await executing;
  }
  const execution = await executing;
  assert.equal(execution.results[0]?.status, 'completed', JSON.stringify(execution));
  assert.deepEqual(f.sshCommands.map(({ signal, ...command }) => command), [
    { deviceId: 'xiangyang', command: 'benchgo version', expectedRevision: 'registered' },
  ]);
  assert.equal(f.database.getTask(task.id).status, 'completed');
});

test('official Router loop creates a workspace and binds exactly one Task to its receipt', async t => {
  const f = await fixture(t, { mode: 'workspace', proposal: { title: '整理项目文档', text: '在新工作区撰写项目说明' } });
  await f.send(`在 ${f.workspacePath} 新建工作区，然后撰写项目说明`, 'workspace-and-task');
  assert.equal(await realpath(f.workspacePath), f.workspacePath);
  assert.equal(f.routerSteps(), 3);
  assert.equal(f.database.listTasks().length, 1);
  assert.deepEqual(f.database.listTasks()[0].mandate.project, { id: 'actual-project', path: f.workspacePath });
  assert.equal(f.ctx.sessions.list().length, 1);
});

for (const question of ['有其他设备连接我们这台机器吗？', '手机最后一次访问是什么时候？']) {
  test(`Router selects the read-only tool without admission review or a Task: ${question}`, async t => {
    const f = await fixture(t, { mode: 'direct' });
    await f.send(question, 'device-question');
    assert.deepEqual(f.dispatched.map(row => row.name), ['assistant_device_status']);
    assert.ok(f.dispatched.every(row => row.sessionId === f.agent.id));
    assert.equal(f.routerSteps(), 2);
    assert.equal(f.linkReads(), 1);
    assert.equal(f.database.listTasks().length, 0);
    assert.equal(f.requests.length, 3, 'only the preceding conversation and two current Router steps run');
    assert.equal(f.ctx.sessions.list().length, 1);
    const events = f.agent.session.snapshotEvents();
    assert.equal(events.findLast(event => event.type === 'turn/end')?.data.reason.kind, 'completed');
    assert.match(JSON.stringify(events.filter(event => event.type === 'assistant/message')), /当前实时在线状态未知/);
  });
}

for (const request of ['请只读检查香港服务器负载、内存、磁盘和服务状态。', '开始执行']) {
  test(`Router delegates in the original conversation without a review request: ${request}`, async t => {
    const proposal = { title: '香港服务器巡检', text: '依据原项目连接资料，只读检查香港服务器负载、内存、磁盘和服务状态',
      acceptance: '报告实际发现、检查来源和无法确认的部分，不修改服务器', requestId: 'requested-inspection' };
    const f = await fixture(t, { mode: 'delegate', proposal });
    await f.send(request, 'inspection-question');
    assert.deepEqual(f.dispatched.map(row => row.name), ['assistant_delegate']);
    assert.ok(f.dispatched.every(row => row.sessionId === f.agent.id));
    assert.equal(f.routerSteps(), 2);
    assert.equal(f.linkReads(), 0);
    const [task] = f.database.listTasks();
    assert.ok(task);
    assert.equal(f.database.listTasks().length, 1);
    assert.equal(task.mandate.instruction, request);
    assert.equal(task.target, proposal.text);
    assert.equal(task.mandate.scopeCheck, undefined);
    assert.deepEqual(f.database.assignments(task.id)[0].model, f.workerModel);
    assert.equal(f.requests.length, 3, 'delegation adds no review generation to the two Router steps');
    assert.ok(f.requests.every(row => row.model === f.routerModel.modelId));
    assert.equal(f.ctx.sessions.list().length, 1, 'admission does not create another Router session');
    const events = f.agent.session.snapshotEvents();
    assert.equal(events.findLast(event => event.type === 'turn/end')?.data.reason.kind, 'completed');
    assert.match(JSON.stringify(events.filter(event => event.type === 'assistant/message')), /已安排你要求的只读巡检/);
  });
}
