import { SessionDataProvider } from '../../shared/test/session-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { installWorkerSubagents } from '../src/worker-subagents.mjs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('official child and fork preserve native tools, history and nested delegation', async t => {
  const requireHarness = createRequire(new URL('../../../deepseek-harness/packages/core/agent-loop/package.json', import.meta.url));
  const load = name => import(pathToFileURL(requireHarness.resolve(name)).href);
  const { Context } = await load('@deepseek-ai/cordis');
  const ctx = new Context();
  await ctx.plugin(SessionDataProvider);
  const root = await mkdtemp(join(tmpdir(), 'benchgo-fork-'));
  t.after(async () => {
    await ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  await ctx.plugin(await import('../../../deepseek-harness/packages/session/session-persistence-jsonl/lib/index.js'), { root, compression: 'none' });
  for (const name of ['@deepseek-ai/dsh-llm', '@deepseek-ai/dsh-session-store', '@deepseek-ai/dsh-session-projection', '@deepseek-ai/dsh-system-prompt', '@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-agent', '@deepseek-ai/dsh-agent-loop']) {
    await ctx.plugin((await load(name)).default);
  }
  await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'));
  let dispatched = 0, modelRequests = 0;
  ctx.on('agent/request', (_request, next) => { modelRequests++; return next(); });
  ctx.tools.register({ name: 'read', description: 'Test read', parameters: {}, output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, execute: async () => { dispatched++; return 'read'; } });
  const database = { getTask: () => ({ mandate: { source: { channel: 'desktop' } } }), getSessionRole: () => null,
    renewAssignment: (_id, input) => ({ allowed: input.validateMandate() }) };
  const parent = await ctx.agents.create({ sessionId: 'benchgo-test-worker', agentOptions: { provider: 'test', model: 'local' }, meta: { cwd: process.cwd() }, setup: (scope, agent) => { installWorkerSubagents(scope, agent, {
    ctx, database, assignment: { id: 'assignment', taskId: 'task' },
  }); } });
  const child = await ctx.agents.create({ sessionId: 'benchgo-test-child', meta: { cwd: process.cwd(), origin: 'subagent', parentSession: parent.agent.id, delegationDepth: 1 } });
  const childPrompt = await ctx.systemPrompt.assemble({ scope: child.agent });
  assert.match(JSON.stringify(childPrompt.sections), /benchgo-worker-progress/);
  assert.match(JSON.stringify(childPrompt.sections), /进展：/);
  const execute = () => child.agent.ctx.tools.execute({ agent: child.agent, signal: new AbortController().signal, calls: [{ type: 'tool-call', id: `read-${dispatched}`, name: 'read', arguments: '{}' }] });
  assert.equal((await execute()).results[0].result.isError, false);
  assert.equal((await execute()).results[0].result.isError, false);
  assert.equal(dispatched, 2);
  const grandchild = await ctx.agents.create({ sessionId: 'benchgo-test-grandchild', meta: { cwd: process.cwd(), origin: 'subagent', parentSession: child.agent.id, delegationDepth: 2 } });
  assert.match(JSON.stringify((await ctx.systemPrompt.assemble({ scope: grandchild.agent })).sections), /benchgo-worker-progress/);
  assert.ok(ctx.agents.get('benchgo-test-grandchild'));
  await grandchild.dispose();
  // The RC subagent manager, not the provider, chooses the completed history.
  const { createUserMessage } = await load('@deepseek-ai/dsh-llm');
  parent.agent.session.append('turn/start', { turn: 1 });
  parent.agent.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'private parent history outside the child task slice' }], source: { kind: 'user' } }), { surfaceOp: 'append' });
  parent.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
  const requireFork = createRequire(new URL('../../../deepseek-harness/packages/subagent/subagent-fork-in-process/package.json', import.meta.url));
  const forkModule = await import(pathToFileURL(requireFork.resolve('@deepseek-ai/dsh-subagent-fork-in-process')).href);
  ctx.provide('workingDirectory', { host: () => undefined, get: session => session.header.cwd, ensure: async agent => agent.session.header.cwd, set: async (_agent, cwd) => cwd });
  ctx.provide('sessionQuery', { listSessions: async () => ctx.sessions.list().map(session => ({ header: session.header })) });
  const manager = await import('../../../deepseek-harness/packages/subagent/subagent/lib/index.js');
  await ctx.plugin(manager.default);
  await ctx.plugin(forkModule, { providerName: 'official-fork' });
  const start = Promise.withResolvers();
  const release = Promise.withResolvers();
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    if (agent.session.header.parentSession !== parent.agent.id) return next();
    start.resolve(agent);
    await release.promise;
    return { kind: 'reject' };
  });
  const activation = await ctx.subagents.startActivation({ parent: parent.agent, provider: 'official-fork',
    label: 'history fork', prompt: [{ type: 'text', text: 'child task' }], signal: AbortSignal.timeout(5000) });
  try {
    const fork = await start.promise;
    assert.equal(fork.id, activation.childId);
    assert.equal(fork.session.header.isSeeded, true);
    const events = fork.session.snapshotEvents(), cut = fork.session.inheritedEventCount;
    assert.equal(events[cut - 1].type, 'turn/end');
    assert.equal(events[cut].type, 'session/end-seed');
    assert.match(JSON.stringify(events.slice(0, cut)), /private parent history outside the child task slice/);
  } finally { release.resolve(); }
  assert.equal(modelRequests, 0);
  const sibling = await ctx.agents.create({ sessionId: 'benchgo-test-sibling', meta: { cwd: process.cwd(), origin: 'subagent', parentSession: parent.agent.id, delegationDepth: 1, isSeeded: false } });
  await sibling.dispose();
  await child.dispose(); await parent.dispose();
});
