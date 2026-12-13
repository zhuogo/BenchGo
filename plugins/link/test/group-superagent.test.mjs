import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { mountLink } from '../src/index.mjs';
import { connectionAddresses } from '../src/transport/server.mjs';
import { createAssistantStore } from '../../superagent/src/store.mjs';
import { createAssistantDispatch } from '../../superagent/src/assistant-dispatch.mjs';
import { botResourceDocument } from '../../superagent/src/profile-documents.mjs';
import { createGroupBotDirectory, groupBotConnection, groupBotOperation } from '../../superagent/src/group-bot-directory.mjs';
import { createConnectionSettingsAdapter } from '../../superagent/src/connection-settings-adapter.mjs';
import { createManagementHttp } from '../../superagent/src/management-http.mjs';
import { createSettingsManagement } from '../../base/src/settings-management.mjs';
import { channelSessionKey } from '../../superagent/src/channel-policy.mjs';

async function host(t, name) {
  const root = await mkdtemp(join(tmpdir(), 'benchgo-group-superagent-'));
  const directory = join(root, 'link');
  let link, store, settings;
  t.after(async () => { await link?.close(); await settings?.close(); store?.close(); await rm(root, { recursive: true, force: true }); });
  await mkdir(directory);
  await writeFile(join(root, 'index.html'), '<!doctype html><html><head></head></html>');
  await writeFile(join(directory, 'devices.json'), JSON.stringify({ name, host: '::', port: 0 }));

  const routes = new Map();
  const ctx = {
    get: key => key === 'assistant' ? assistant : key === 'benchgoLink' ? link : undefined,
    webServer: { renderIndex: html => html },
    workspaceRegistry: { list: () => [] },
    connection: { fetch: { register: route => { routes.set(route.path, route); return () => routes.delete(route.path); } } },
    effect: fn => fn(),
  };
  store = await createAssistantStore({ dataDirectory: root, profileScope: () => link?.profileScope() });
  settings = createSettingsManagement({ directory: root });
  await settings.register(createConnectionSettingsAdapter(store.connections, { listBots: store.bots.list })).ready;
  const messages = new Map();
  const engine = {
    listBots: () => store.bots.list(),
    async createBot({ name: botName }) {
      const id = randomUUID(), threadId = `thread-${id}`;
      const bot = await store.bots.create({ id, threadId, pinned: false, createdAt: new Date().toISOString() }, botName);
      const { threads } = await store.getState();
      await store.updateState({ threads: threads.map(row => row.id === threadId ? { ...row, sessionId: `session-${name}-${threadId}` } : row) });
      return bot;
    },
    pinBot: (id, pinned) => store.bots.pin(id, pinned),
    botDocument: (bot, input, origin) => botResourceDocument(store, bot, input, origin),
    botModelCatalog: async () => ({
      providers: [{ id: `Provider:${name}`, name }], models: [{ provider: `Provider:${name}`, id: `Model:${name}/01` }],
    }),
    setBotModel: (id, model, revision) => store.bots.setModel(id, model, revision),
    async ensureSession({ threadId }) { return { id: `session-${name}-${threadId}` }; },
    async channelThreads(botId) { return (await store.getState()).threads.filter(row => row.botId === botId && row.sourceKey); },
    async sideThreads(bot) { return (await store.getState()).threads.filter(row => row.botId === bot.id && row.id !== bot.threadId && !row.sourceKey); },
    async createThread(parentThreadId) {
      const { id: botId } = await store.bots.forThread(parentThreadId);
      const { threads } = await store.getState(), id = `side-${randomUUID()}`;
      const thread = { id, botId, title: '新旁聊', sessionId: `session-${name}-${id}`, archived: false };
      await store.updateState({ threads: [...threads, thread] });
      return thread;
    },
    async archiveThread(id, archived) {
      const { threads } = await store.getState();
      await store.updateState({ threads: threads.map(row => row.id === id ? { ...row, archived } : row) });
    },
    async history(threadId) {
      return { sessionId: `session-${name}-${threadId}`, messages: [...messages.values()].filter(row => row.threadId === threadId),
        requests: [], hasMore: false, running: false };
    },
    async send({ threadId, expectedSessionId, text, requestId }) {
      if (expectedSessionId !== `session-${name}-${threadId}`)
        throw Object.assign(new Error('BOT 的会话已变化'), { code: 'BOT_SESSION_CHANGED', status: 409 });
      if (!messages.has(requestId)) messages.set(requestId, { seq: messages.size + 1, role: 'user', text, threadId });
    },
  };
  const assistant = { groupBotOperation: (query, origin) => query.op === 'connection'
    ? groupBotConnection({ store, dispatch }, query, origin) : groupBotOperation(engine, query, origin), groupProfileOperation: store.groupProfile.local };
  link = await mountLink(ctx, { directory, workbenchRoot: root, env: {} });
  const management = createManagementHttp({ settings, profileId: store.profileId, readConnection: store.connections.read });
  const dispatch = createAssistantDispatch({ ctx, engine, store, management, shutdown: new AbortController() });
  const launch = await routes.get('/api/commander-devices').fetch(new Request('http://127.0.0.1/api/commander-devices', {
    method: 'POST', body: JSON.stringify({ action: 'launch' }),
  }));
  assert.equal(launch.status, 200);
  const { url } = await launch.json();
  const entry = await fetch(url, { redirect: 'manual' });
  assert.equal(entry.status, 303);
  const base = new URL(entry.headers.get('location'), url);
  return {
    link, store,
    assistant: input => dispatch(input, { principal: { kind: 'owner' } }),
    async device(input) {
      const response = await fetch(new URL('api/devices', base), {
        method: 'POST', headers: { 'content-type': 'application/json', origin: base.origin }, body: JSON.stringify(input),
      });
      const result = await response.json();
      assert.equal(response.status, 200, result.error);
      return result;
    },
  };
}

test('signed group hosts expose BOT ownership and use one versioned profile through Link', async t => {
  if (!connectionAddresses().length) return t.skip('No non-loopback interface available');
  const mac = await host(t, 'Mac'), windows = await host(t, 'Windows');
  const alice = await mac.assistant({ action: 'createBot', name: '小明' });
  const bob = await windows.assistant({ action: 'createBot', name: '小红' });
  const invitation = await windows.link.admin({ action: 'pairing', mode: 'lan' });
  const pair = await mac.device({ action: 'pair', uri: invitation.uri, joinGroup: true });
  const [pending] = windows.link.status().pending;
  await windows.link.admin({ action: 'confirm', id: pending.id });
  assert.equal((await mac.device({ action: 'pairStatus', requestId: pair.requestId })).direction, 'group');

  const { bots, hosts } = await windows.assistant({ action: 'groupBots' });
  assert.equal(hosts.length, 2);
  assert.ok(hosts.every(row => row.online));
  const macBot = bots.find(row => row.id === alice.id);
  const windowsBot = bots.find(row => row.id === bob.id);
  const defaults = bots.filter(row => row.id === 'default');
  assert.deepEqual(defaults.map(row => [row.name, row.hostId]), [['野生BOT', macBot.hostId]]);
  assert.equal(macBot.local, false);
  assert.equal(windowsBot.local, true);
  const target = { action: 'botDocument', botId: macBot.id, hostId: macBot.hostId, hostGeneration: macBot.hostGeneration };
  const name = 'AGENTS.md';
  const { document: botDocument } = await windows.assistant({ ...target, document: { op: 'read', name } });
  const content = 'Mac 上的工作约定';
  await windows.assistant({ ...target, document: { op: 'update', name, content, expectedHash: botDocument.hash } });
  assert.equal((await (await mac.store.bots.documentsForThread(alice.threadId)).read(name)).content, content);
  assert.notEqual((await (await windows.store.bots.documentsForThread(bob.threadId)).read(name)).content, content);
  await assert.rejects(windows.assistant({ ...target, document: { op: 'read', name: 'USER.md' } }), { code: 'INVALID_BOT_DOCUMENT' });
  const localDefault = await windows.assistant({ action: 'openBot', botId: 'default', hostId: windowsBot.hostId });
  assert.equal(localDefault.sessionId, 'session-Windows-main');
  const botRef = { botId: macBot.id, hostId: macBot.hostId, hostGeneration: macBot.hostGeneration };
  const opened = await windows.assistant({ action: 'openBot', ...botRef });
  assert.equal(opened.threadId, alice.threadId);
  assert.equal(opened.sessionId, `session-Mac-${alice.threadId}`);
  assert.equal(opened.hostId, macBot.hostId);
  assert.equal(opened.local, false);
  const conversation = { ...botRef, sessionId: opened.sessionId };
  const message = { action: 'groupBotSend', ...conversation, text: '请核对原 BOT 对话', requestId: 'chat-1' };
  assert.equal((await windows.assistant(message)).requestId, 'chat-1');
  assert.equal((await windows.assistant(message)).requestId, 'chat-1');
  assert.deepEqual((await windows.assistant({ action: 'groupBotHistory', ...conversation })).messages,
    [{ seq: 1, role: 'user', text: '请核对原 BOT 对话' }]);
  await assert.rejects(windows.assistant({ ...message, sessionId: localDefault.sessionId }), { code: 'BOT_SESSION_CHANGED' });
  await assert.rejects(windows.assistant({ ...message, text: '/clear' }), { code: 'INVALID_BOT_MESSAGE' });
  await assert.rejects(windows.assistant({ action: 'groupBotHistory', ...conversation, hostGeneration: 'revoked' }), { code: 'BOT_HOST_UNAVAILABLE' });
  const other = await mac.assistant({ action: 'createBot', name: '另一 BOT' });
  const source = { channel: 'feishu', sourceType: 'direct', conversationId: 'room', chatId: 'room', appId: 'test-app' };
  const { threads } = await mac.store.getState();
  await mac.store.updateState({ threads: [...threads, ...[alice, other].map(bot => {
    const id = `im-${bot.id}`, target = { ...source, connectionId: `${bot.id}:feishu`, botId: bot.id };
    return { id, botId: bot.id, sessionId: `session-Mac-${id}`, title: '飞书私聊', sourceKey: channelSessionKey(target), source: target, archived: false };
  })] });
  const channel = (await windows.assistant({ action: 'groupBotCommunications', ...botRef })).threads;
  assert.deepEqual(channel.map(row => row.id), [`im-${alice.id}`]);
  const openedChannel = await windows.assistant({ action: 'openBotChannel', ...botRef, threadId: channel[0].id });
  const channelRef = { ...botRef, threadId: openedChannel.threadId, sessionId: openedChannel.sessionId };
  await windows.assistant({ action: 'groupBotChannelSend', ...channelRef, text: '回复原通讯会话', requestId: 'channel-1' });
  assert.deepEqual((await windows.assistant({ action: 'groupBotChannelHistory', ...channelRef })).messages.map(row => row.text), ['回复原通讯会话']);
  await assert.rejects(windows.assistant({ action: 'openBotChannel', ...botRef, threadId: `im-${other.id}` }), { code: 'BOT_SESSION_CHANGED' });
  await assert.rejects(windows.assistant({ action: 'groupBotChannelHistory', ...channelRef, sessionId: opened.sessionId }), { code: 'BOT_SESSION_CHANGED' });
  await assert.rejects(windows.assistant({ action: 'groupBotHistory', ...channelRef }), { code: 'BOT_SESSION_CHANGED' });
  const sideAction = (operation, args) => windows.assistant({ action: 'groupBotThreads', ...botRef, operation, ...args });
  const side = await sideAction('create');
  assert.deepEqual((await sideAction('list')).threads.map(row => row.id), [side.threadId]);
  const sideRef = { ...botRef, threadId: side.threadId, sessionId: side.sessionId };
  await windows.assistant({ action: 'groupBotSend', ...sideRef, text: '回复原旁聊', requestId: 'side-1' });
  assert.deepEqual((await windows.assistant({ action: 'groupBotHistory', ...sideRef })).messages.map(row => row.text), ['回复原旁聊']);
  await sideAction('archive', { threadId: side.threadId, archived: true });
  await assert.rejects(sideAction('open', { threadId: side.threadId }), { code: 'BOT_SESSION_CHANGED' });
  await sideAction('archive', { threadId: side.threadId, archived: false });
  assert.equal((await sideAction('open', { threadId: side.threadId })).sessionId, side.sessionId);
  const connection = (input, ref = botRef) => windows.assistant({ action: 'groupBotConnection', ...ref, connection: { channel: 'feishu', ...input } });
  assert.equal((await connection({ action: 'connections' })).revision, 0);
  const updated = await connection({ action: 'connectionConfigure', revision: 0, patch: { appId: 'owned-on-mac' }, botId: other.id, threadId: other.threadId });
  assert.equal(updated.botId, alice.id);
  assert.equal(mac.store.connections.read('feishu', alice.id).config.appId, 'owned-on-mac');
  assert.equal(mac.store.connections.read('feishu', other.id).revision, 0);
  assert.equal(windows.store.connections.read('feishu', bob.id).revision, 0);
  await assert.rejects(connection({ action: 'connections', channel: 'api' }), { code: 'GROUP_BOT_CHANNEL_DENIED' });
  await assert.rejects(connection({ action: 'connectionConfigure', revision: 0, patch: { appId: 'wrong' } }, { ...botRef, hostGeneration: 'revoked' }), { code: 'BOT_HOST_UNAVAILABLE' });
  await windows.assistant({ action: 'pinBot', ...botRef, pinned: true });
  assert.equal((await mac.assistant({ action: 'listBots' }))[0].id, alice.id);
  await mac.store.bots.updateProfile(alice.threadId, { name: '改名的小明' }, { kind: 'user', threadId: alice.threadId });
  const renamed = (await windows.assistant({ action: 'listBots' })).find(row => row.id === alice.id);
  assert.equal(renamed.name, '改名的小明');
  assert.equal(renamed.hostId, macBot.hostId);
  assert.equal(renamed.threadId, macBot.threadId);
  await assert.rejects(windows.assistant({ action: 'openBot', ...botRef, hostGeneration: 'revoked' }), { code: 'BOT_HOST_UNAVAILABLE' });
  const catalog = await windows.assistant({ action: 'botModelCatalog', ...botRef });
  assert.deepEqual(catalog.models, [{ provider: 'Provider:Mac', id: 'Model:Mac/01' }]);
  const model = { providerId: 'Provider:Mac', modelId: 'Model:Mac/01' };
  const updateModel = (value, revision, target = botRef) => windows.assistant({ action: 'setBotModel', ...target, model: value, revision });
  await assert.rejects(updateModel(model, 0, { ...botRef, hostGeneration: undefined }), { code: 'BOT_HOST_UNAVAILABLE' });
  assert.deepEqual(await updateModel(model, 0), { botId: macBot.id, model, revision: 1 });
  assert.deepEqual((await mac.store.bots.forThread(alice.threadId)).modelPreference, { model, revision: 1 });
  assert.equal((await windows.store.bots.forThread(bob.threadId)).modelPreference, undefined);
  assert.deepEqual((await windows.assistant({ action: 'listBots' })).find(bot => bot.id === macBot.id).modelPreference, { model, revision: 1 });
  await assert.rejects(updateModel(null, 0), { code: 'REVISION_CONFLICT', revision: 1 });
  assert.deepEqual(await updateModel(null, 1), { botId: macBot.id, model: null, revision: 2 });

  const document = (device, bot, input) => device.assistant({ action: 'profileDocuments', threadId: bot.threadId, ...input });
  const read = (device, bot, name) => document(device, bot, { op: 'read', name });
  const profile = await read(windows, bob, 'USER.md');
  const writes = await Promise.allSettled([mac, windows].map((device, index) => document(device, [alice, bob][index], {
    op: 'update', name: 'USER.md', content: `共享偏好 ${index}`, expectedHash: profile.document.hash,
  })));
  const saved = writes.find(result => result.status === 'fulfilled').value.document;
  assert.equal(writes.find(result => result.status === 'rejected').reason.code, 'HASH_CONFLICT');
  assert.equal(writes.find(result => result.status === 'rejected').reason.hash, saved.hash);
  assert.equal((await read(windows, bob, 'USER.md')).document.hash, saved.hash);
  assert.equal((await mac.store.documents.read('USER.md')).hash, saved.hash);
  assert.notEqual((await windows.store.documents.read('USER.md')).hash, saved.hash);
  assert.equal((await windows.store.getContext(bob.threadId)).documents.find(row => row.name === 'USER.md').content, saved.content);
  assert.equal((await windows.store.getContext(bob.threadId)).bot.name, '小红');
  const soul = (await read(windows, bob, 'SOUL.md')).document;
  await document(windows, bob, { op: 'update', name: 'SOUL.md', content: '小红的人设', expectedHash: soul.hash });
  assert.notEqual((await read(mac, alice, 'SOUL.md')).document.content, '小红的人设');
  await assert.rejects(windows.link.profileScope().devices.find(row => row.id === macBot.hostId)
    .read({ op: 'documents', input: { op: 'read', name: 'SOUL.md' } }), { code: 'INVALID_GROUP_PROFILE_DOCUMENT' });

  const memory = await windows.assistant({ action: 'memorySave', threadId: bob.threadId, memory: { content: '以后回复用中文' } });
  assert.equal(memory.source.botId, bob.id);
  assert.equal(memory.source.hostId, windowsBot.hostId);
  assert.equal(memory.source.threadId, bob.threadId);
  assert.equal(memory.source.sessionId, `session-Windows-${bob.threadId}`);
  const found = await mac.assistant({ action: 'memorySearch', query: '中文' });
  assert.ok(found.memories.some(row => row.id === memory.id));
  assert.ok((await windows.store.getContext(bob.threadId, { incoming: '用中文回复' })).memories.some(row => row.id === memory.id));
  const edited = await mac.assistant({ action: 'memorySave', threadId: alice.threadId, revision: memory.revision,
    memory: { id: memory.id, content: '以后回复用简明中文' } });
  await assert.rejects(windows.assistant({ action: 'memoryDelete', id: memory.id, revision: memory.revision, threadId: bob.threadId }), {
    code: 'REVISION_CONFLICT', revision: edited.revision,
  });
  await windows.assistant({ action: 'memoryDelete', id: memory.id, revision: edited.revision, threadId: bob.threadId });
  assert.deepEqual((await mac.assistant({ action: 'memorySearch', query: '中文' })).memories, []);
  assert.deepEqual((await windows.store.getContext(bob.threadId, { incoming: '用中文回复' })).memories, []);

  const learning = await windows.assistant({ action: 'memoryLearning' });
  await windows.store.groupProfile.configureLearning({ excludedTerms: ['共享测试词'] }, { expectedHash: learning.hash });
  assert.deepEqual((await mac.assistant({ action: 'memoryLearning' })).excludedTerms, ['共享测试词']);
  assert.deepEqual((await windows.store.memory.learning()).excludedTerms, []);

  await mac.link.close();
  const offline = await windows.assistant({ action: 'groupBots' });
  const cachedBot = offline.bots.find(row => row.id === alice.id);
  assert.equal(cachedBot.online, false);
  assert.equal(cachedBot.hostId, macBot.hostId);
  assert.equal(cachedBot.name, renamed.name);
  assert.ok(cachedBot.observedAt);
  assert.equal(offline.bots.filter(row => row.id === 'default').length, 1);
  const freshDirectory = createGroupBotDirectory({ engine: { listBots: windows.store.bots.list }, link: () => windows.link });
  const cold = await freshDirectory.list();
  assert.deepEqual(cold.bots.filter(row => row.id === 'default').map(row => [row.hostId, row.hostGeneration, row.online]),
    [[macBot.hostId, macBot.hostGeneration, false]]);
  const fallback = await read(windows, bob, 'USER.md');
  assert.equal(fallback.sharedProfile.online, false);
  assert.equal(fallback.sharedProfile.source, 'local');
  assert.equal(fallback.document.hash, profile.document.hash);
  await assert.rejects(document(windows, bob, { op: 'update', name: 'USER.md', content: '离线更新', expectedHash: fallback.document.hash }),
    { code: 'GROUP_ASSISTANT_OFFLINE' });
  assert.equal((await windows.store.documents.read('USER.md')).hash, profile.document.hash);
});
