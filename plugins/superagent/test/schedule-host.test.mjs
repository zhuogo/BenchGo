import { SessionDataProvider } from '../../shared/test/session-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createAssistantStore } from '../src/store.mjs';
import { createAssistantEngine } from '../src/engine.mjs';
import { createScheduleBridge } from '../src/schedule-bridge.mjs';
import { registerRouterScheduleTools } from '../src/router-schedule-tools.mjs';
import { createAssessmentRunner } from '../src/assessment-runner.mjs';
import { createOrchestrationRuntime } from '../src/orchestration-runtime.mjs';
import { authorizeAssessment, readAssessmentPolicy } from '../src/assessment-policy.mjs';
import { installRoleHost } from './role-host-fixture.mjs';

const load = (directory, name) => import(pathToFileURL(createRequire(new URL(`../../../deepseek-harness/packages/${directory}/package.json`, import.meta.url)).resolve(name)).href);
const { Context } = await load('core/agent-loop', '@deepseek-ai/cordis');
const { default: LlmRuntime, LlmAdapter } = await load('core/agent-loop', '@deepseek-ai/dsh-llm');
const core = await Promise.all(['session-store', 'session-projection', 'system-prompt', 'tools', 'agent', 'agent-loop'].map(name => load('core/agent-loop', `@deepseek-ai/dsh-${name}`)));

test('official Host Schedule persists a due reminder and enters SuperAgent Eval without a Router model request', { timeout: 20000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'superagent-schedule-host-'));
  const ctx = new Context();
  let engine, bridge, store, runner, runtime;
  t.after(async () => {
    await runtime?.stop(); await bridge?.stop(); await runner?.stop(); await engine?.dispose(); await ctx.fiber.dispose();
    store?.close(); await rm(directory, { recursive: true, force: true });
  });
  await ctx.plugin(LlmRuntime);
  await ctx.plugin(SessionDataProvider);
  for (let i = 0; i < core.length; i++) await ctx.plugin(core[i].default);
  await ctx.plugin(await load('core/tool-registry-native', '@deepseek-ai/dsh-tool-registry-native'));
  await installRoleHost(ctx);
  await ctx.plugin((await load('llm/token-meter', '@deepseek-ai/dsh-token-meter')).default);
  await ctx.plugin(await load('session/session-persistence-jsonl', '@deepseek-ai/dsh-session-persistence-jsonl'), { root: join(directory, 'sessions'), compression: 'none' });
  await ctx.plugin((await load('storage/storage', '@deepseek-ai/dsh-storage')).default);
  await ctx.plugin(await load('storage/storage-json', '@deepseek-ai/dsh-storage-json'), { root: join(directory, 'host-storage') });
  await ctx.plugin(await load('storage/storage-domain', '@deepseek-ai/dsh-storage-domain'), { backend: 'json' });
  ctx.provide('sessionController', { resolveAgent: async id => {
    const agent = ctx.agents.get(id);
    if (!agent) throw new Error('Unknown schedule session');
    return { agent };
  } });
  await ctx.plugin((await load('schedule/schedule', '@deepseek-ai/dsh-schedule')).default);
  await ctx.plugin(await load('schedule/tool-schedule', '@deepseek-ai/dsh-tool-schedule'));
  ctx.provide('sessionQuery', { listSessions: () => ctx.sessionPersistence.list() });
  let requests = 0;
  class Adapter extends LlmAdapter {
    async resolveModel(provider, id) { return { provider, id, name: id, context: { contextWindow: 131072 } }; }
    async *stream() { requests++; yield { type: 'finish', reason: { kind: 'stop' } }; }
  }
  ctx.llm.registerAdapter(['schedule-test'], new Adapter());
  store = await createAssistantStore({ dataDirectory: join(directory, 'assistant') });
  await store.updateConfig({ models: [{ providerId: 'schedule-test', modelId: 'exact-model' }] });
  const readPolicy = () => readAssessmentPolicy(store, { list: () => [] });
  // Match the plugin's injecting scope, so optional service visibility is tested.
  let mounted;
  await ctx.plugin({ inject: ['agents', 'llm', 'sessions', 'sessionQuery', 'sessionProjections', 'tokenMeter', 'agentPresets', 'permissionPresets', 'sandboxPolicy', 'approval'], async apply(scope) {
    bridge = createScheduleBridge({ ctx: scope, store, readPolicy });
    mounted = bridge.available();
    engine = await createAssistantEngine({ ctx: scope, store, scheduleBridge: bridge, compactionPlugin: (await load('compaction/compaction-basic', '@deepseek-ai/dsh-compaction-basic')).default,
      setupTools(router, { agent }) {
        registerRouterScheduleTools({ schedule: ctx.schedule, ownerAgent: agent, managementScope: async () => true,
          projectSchedules: async () => {}, register: (name, description, properties, required, execute) => router.tools.register({ name, description,
            parameters: { type: 'object', properties, required }, output: { schema: { type: 'object' }, render: () => [] }, execute }) });
      } });
  } });
  assert.equal(mounted, true, 'Schedule must be available from the actual scoped plugin');
  await bridge.start();
  const agent = await engine.ensureSession();
  assert.ok(ctx.tools.get('schedule_run', agent));
  assert.ok(ctx.tools.get('schedule_list', agent).parameters.properties.query);
  const record = await ctx.schedule.create({ title: 'Host integration', prompt: '检查一次并交付证据', timing: { kind: 'after', after_seconds: 1 },
    target: { kind: 'session', sessionId: agent.id } }, agent.id);
  let history;
  for (const deadline = Date.now() + 6000; Date.now() < deadline;) {
    history = await ctx.schedule.history({ id: record.id, limit: 1 });
    if (history.records?.length && store.orchestration.candidates().length) break;
    await delay(20);
  }
  assert.equal(history.records.length, 1, 'official Host persisted the inbox delivery receipt');
  await agent.whenIdle();
  assert.equal(requests, 0, 'Schedule cannot execute directly in the Router conversation');
  const [candidate] = store.orchestration.candidates();
  assert.equal(candidate.status, 'queued');
  const trigger = store.orchestration.getTrigger(candidate.triggerId);
  assert.equal(trigger.source.scheduleId, record.id);
  assert.equal(trigger.source.occurrenceAt, record.scheduledAt);
  assert.equal(trigger.content, history.records[0].prompt);
  await bridge.tick();
  assert.equal(store.orchestration.candidates().length, 1, 'receipt scan deduplicates the inbox hook');
  runner = createAssessmentRunner({ database: store.orchestration, readPolicy, authorize: authorizeAssessment,
    assess: async ({ candidates }) => candidates.map(row => ({ candidateId: row.candidateId, outcome: 'accept', target: trigger.content, acceptance: '提供证据', reason: 'official due reminder' })),
  });
  await runner.tick();
  assert.equal(store.orchestration.listTasks().length, 1);
  const [task] = store.orchestration.listTasks();
  assert.equal(task.mandate.admission, 'desktop-schedule');
  runtime = createOrchestrationRuntime({ ctx, store, execute: async () => ({ summary: '完成检查', completion: { kind: 'completed' }, evidenceRefs: [] }) });
  await runtime.tick();
  assert.equal(store.orchestration.getTask(task.id).continuationWait, null);
  assert.equal(store.orchestration.assignments(task.id).length, 1);

  const tools = new Map();
  const caller = { session: { id: 'another-router-session' } };
  const exec = { agent: caller, signal: new AbortController().signal };
  let localOwner = false;
  registerRouterScheduleTools({ schedule: ctx.schedule, ownerAgent: caller,
    managementScope: async () => localOwner, projectSchedules: async () => {},
    register: (name, _description, _properties, _required, execute) => tools.set(name, execute) });
  const call = (name, input) => tools.get(name)(input, exec);
  const recurring = await ctx.schedule.create({ title: 'FDE 报告', prompt: '整理报告',
    timing: { kind: 'every', every_seconds: 3600 }, target: { kind: 'session', sessionId: agent.id } }, agent.id);
  assert.deepEqual((await call('schedule_list', { query: 'FDE' })).items, []);
  assert.equal((await call('schedule_delete', { id: recurring.id })).code, 'schedule_not_found');
  localOwner = true;
  assert.deepEqual((await call('schedule_list', { query: 'fde' })).items.map(row => row.id), [recurring.id]);
  assert.equal((await call('schedule_view', { id: recurring.id })).target.sessionId, agent.id);
  const paused = await call('schedule_update', { id: recurring.id, active: false, expectedUpdatedAt: recurring.updatedAt ?? null });
  assert.equal(paused.status, 'paused');
  assert.equal((await call('schedule_delete', { id: recurring.id, expectedUpdatedAt: recurring.updatedAt ?? null })).code, 'schedule_conflict');
  assert.equal((await call('schedule_update', { id: recurring.id, active: true })).status, 'active');
  assert.equal((await call('schedule_history', { id: record.id })).records.length, 1);
  const armed = await ctx.schedule.view({ id: recurring.id });
  assert.equal((await call('schedule_run', { id: recurring.id })).scheduledAt, armed.scheduledAt);
  assert.equal((await call('schedule_history', { id: recurring.id })).records.length, 1);
  assert.equal((await call('schedule_delete', { id: recurring.id })).deleted, true);
  assert.equal((await ctx.schedule.view({ id: recurring.id })).code, 'schedule_not_found');
});
