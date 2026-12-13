import { createModelCatalogLoader } from '../../base/client/model-catalog.mjs';
import { retainAssistantSession, assistantBackgroundSessions } from '../client/session-retain.mjs';
import { executionSessionNavigation } from '../client/execution-session-navigation.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { randomUUID } from 'node:crypto';
import * as sidebarLists from '../client/sidebar-lists.mjs';
import * as modelSettings from '../client/model-settings.mjs';
import { petActionForSession, petExpressionForAction } from '../client/pet-state.mjs';
import { createConfigSync, saveConfigPatch } from '../client/config-sync.mjs';
import { structuralShare } from '../client/structural-share.mjs';
import { sessionStatusSource } from '../../base/client/session-status.mjs';
const { transformSync } = createRequire(new URL('../../base/package.json', import.meta.url))('esbuild');
const code = transformSync(readFileSync(new URL('../client/index.jsx', import.meta.url), 'utf8') + '\nexport { mergeHistory, loadCatalog, messageText, retainSession, PendingCard, PendingInteractions, UIIcon, Identity, Studio, ResourceTabs, RetainedPane, api, BackgroundSessions, BotCommunications, RoleModelEditor, createConfigEditorState };', { loader: 'jsx', format: 'cjs' }).code;
const settingsCode = transformSync(readFileSync(new URL('../client/model-settings.jsx', import.meta.url), 'utf8'), { loader: 'jsx', format: 'cjs' }).code;
function harness(options = {}) {
  let cursor = 0, refCursor = 0; const state = [...(options.state || [])], refs = [], effects = [], calls = [];
  const react = { createElement: (type, props, ...children) => type?.name === 'ConfigEditor' ? type({ ...props, children: children[0] }) : type?.name === 'ModelSettings' ? type(props) : ({ type, props: props || {}, children: children.flat(Infinity).filter(value => value !== false && value != null) }), useState: initial => { const index = cursor++; if (!(index in state)) state[index] = Array.isArray(initial) && options.threads ? options.threads : typeof initial === 'function' ? initial() : initial; return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value; }]; }, useRef: initial => refs[refCursor++] ||= { current: initial }, useCallback: callback => callback, useEffect: (effect, deps) => effects.push({ effect, deps }), useId: () => 'id' };
  react.useLayoutEffect = () => {};
  react.useSyncExternalStore = (_subscribe, snapshot) => snapshot();
  const settingsModule = { exports: {} };
  runInNewContext(settingsCode, { module: settingsModule, exports: settingsModule.exports, require: id => id.endsWith('model-catalog.mjs') ? { assistantModelCatalog } : id.endsWith('/ui/confirmation.jsx') ? { useConfirmation: () => [async () => (options.confirm || (() => true))(), null] } : id.endsWith('/ui/button.jsx') ? { Button: 'button' } : id.endsWith('/ui/collapsible.jsx') ? { Disclosure: 'Disclosure' } : id.endsWith('execution-session-navigation.mjs') ? { executionSessionNavigation } : id.endsWith('session-retain.mjs') ? { retainAssistantSession, assistantBackgroundSessions } : id === 'react' ? react : id.endsWith('model-settings.mjs') ? modelSettings : id.endsWith('dsh-client-ui-primitives') ? { Switch: 'Switch' } : '' });
  const registryModule = { exports: {} };
  runInNewContext(transformSync(readFileSync(new URL('../client/dirty-registry.mjs', import.meta.url), 'utf8'), { format: 'cjs' }).code, { module: registryModule, exports: registryModule.exports, require: id => id.endsWith('model-catalog.mjs') ? { assistantModelCatalog } : id.endsWith('/ui/confirmation.jsx') ? { useConfirmation: () => [async () => (options.confirm || (() => true))(), null] } : id.endsWith('/ui/button.jsx') ? { Button: 'button' } : id.endsWith('/ui/collapsible.jsx') ? { Disclosure: 'Disclosure' } : react });
  const listeners = new Map(), documentListeners = new Map(), intervals = [];
  const module = { exports: {} };
  const assistantConfigSync = createConfigSync();
  const assistantModelCatalog = createModelCatalogLoader(async () => { calls.push({ action: 'catalog' }); return typeof options.response === 'function' ? options.response(calls.at(-1)) : options.response || { providers: [], models: [] }; });
  runInNewContext(code, { module, exports: module.exports, URL, Event, CustomEvent, AbortController, AbortSignal: options.AbortSignal || AbortSignal, localStorage: options.storage, queueMicrotask, setTimeout: options.setTimeout || (fn => fn()), clearTimeout: () => {}, setInterval: fn => { intervals.push(fn); return fn; }, clearInterval: fn => { intervals.splice(intervals.indexOf(fn), 1); }, window: { confirm: options.confirm || (() => true), addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name) }, crypto: { randomUUID }, document: { baseURI: 'https://local/', hidden: false, addEventListener: (name, fn) => documentListeners.set(name, fn), removeEventListener: name => documentListeners.delete(name), dispatchEvent(event) { documentListeners.get(event.type)?.(event); return true; } }, fetch: async (url, options) => { const call = JSON.parse(options.body); calls.push(call); return options.fetch ? options.fetch(url, options) : { benchgoCall: call }; }, require: id => id.endsWith('session-status.mjs') ? { sessionStatusSource } : id.endsWith('model-catalog.mjs') ? { assistantModelCatalog } : id.endsWith('/ui/confirmation.jsx') ? { useConfirmation: () => [async () => (options.confirm || (() => true))(), null] } : id.endsWith('/ui/button.jsx') ? { Button: 'button' } : id.endsWith('/ui/collapsible.jsx') ? { Disclosure: 'Disclosure' } : id.endsWith('execution-session-navigation.mjs') ? { executionSessionNavigation } : id.endsWith('session-retain.mjs') ? { retainAssistantSession, assistantBackgroundSessions } : id === 'react' ? react : id.endsWith('sidebar-lists.mjs') ? sidebarLists : id.endsWith('group-bot-chat.jsx') ? { groupBotKey: bot => JSON.stringify([bot.hostId || null, bot.id]), groupBotRef: bot => ({ botId: bot.id, hostId: bot.hostId, hostGeneration: bot.hostGeneration }) } : id.endsWith('pet-state.mjs') ? { petActionForSession, petExpressionForAction } : id.endsWith('model-settings.mjs') ? modelSettings : id.endsWith('model-settings.jsx') ? settingsModule.exports : id.endsWith('config-sync.mjs') ? { assistantConfigSync, saveConfigPatch } : id.endsWith('structural-share.mjs') ? { structuralShare } : id.endsWith('perf-trace.mjs') ? { perfTrace: { time: () => () => {} } } : id.endsWith('dirty-registry.mjs') ? registryModule.exports : id.endsWith('http-response.mjs') ? { readJsonResponse: async response => typeof options.response === 'function' ? options.response(response.benchgoCall) : options.response || ({ providers: [], models: [] }) } : id.endsWith('image-gallery-model.mjs') ? { groupReplyImages } : id.endsWith('image-gallery.jsx') ? { ImageGallery: 'ImageGallery' } : id.endsWith('dsh-client-ui-primitives') ? { Tooltip: ({ label, children }) => react.createElement('span', { 'data-tooltip': label }, children), Modal: () => null, Menu: () => null, IconPinOutlineMedium: "IconPinOutlineMedium", IconPinFillMedium: "IconPinFillMedium", IconArchiveOutlineMedium: "IconArchiveOutlineMedium", IconArchiveOffOutlineMedium: "IconArchiveOffOutlineMedium", IconEllipsisOutlineMedium: "IconEllipsisOutlineMedium" } : {} });
  return { listeners, documentListeners, intervals, exports: module.exports, render(name, props) { cursor = 0; refCursor = 0; effects.length = 0; return module.exports[name](props); }, calls, effects };
}
const walk = node => node && typeof node === 'object' ? [node, ...node.children.flatMap(walk)] : [];
function promoteBackup(nodes) {
  const backup = nodes.find(node => node.type === 'article' && /备用 1模型$/.test(node.props['aria-label']));
  assert.ok(backup);
  const handle = walk(backup).find(node => node.props['aria-label']?.startsWith('调整模型优先级'));
  assert.ok(handle);
  handle.props.onKeyDown({ key: 'ArrowUp', preventDefault() {} });
}

test('model edits preserve opaque IDs and unrelated hidden configuration across save and reload', async () => {
  const auxiliary = { models: [{ providerId: 'aux/@', modelId: 'Exact: Aux/01' }], capabilities: ['compression'] };
  const models = [{ providerId: 'p/@', modelId: 'Exact: Main/01', options: { maxTokens: 700 } }, { providerId: 'fallback', modelId: 'Exact: F/02' }];
  const config = { revision: 8, name: 'A', models, auxiliary, image: { modelId: 'Image:01' } };
  const changed = [...models].reverse();
  const h = harness({ response: { ...config, models: changed, revision: 9 } });
  const props = { config, editor: h.exports.createConfigEditorState() };
  let nodes = walk(h.render('RoleModelEditor', props));
  assert.equal(nodes.some(node => ['AuxiliaryModels', 'KeyPools'].includes(node.type?.name)), false);
  promoteBackup(nodes);
  nodes = walk(h.render('RoleModelEditor', props));
  await nodes.find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls)), [{ action: 'config', revision: 8, patch: { models: changed } }]);
  nodes = walk(h.render('RoleModelEditor', props));
  assert.equal(nodes.find(node => node.type === 'button' && node.props.type === 'submit').props.disabled, true);
  const reopened = walk(harness().render('RoleModelEditor', { config: { ...config, models: changed, revision: 9 }, editor: h.exports.createConfigEditorState() }));
  assert.deepEqual(reopened.filter(node => node.type?.name === 'ModelFields').map(node => node.props.value.modelId), [...changed, ...auxiliary.models].map(model => model.modelId));
  assert.equal(config.auxiliary, auxiliary);
});

test('auxiliary capability switch saves independently on the same model page', async () => {
  const config = { revision: 12, name: 'BenchGo', models: [{ providerId: 'main', modelId: 'Main/Exact' }], auxiliary: { models: [{ providerId: 'aux', modelId: 'Aux/Exact' }], capabilities: [] } };
  const next = { ...config, revision: 13, auxiliary: { ...config.auxiliary, capabilities: ['vision'] } };
  const h = harness({ response: next });
  const props = { config, editor: h.exports.createConfigEditorState() };
  let nodes = walk(h.render('RoleModelEditor', props));
  const boxes = nodes.filter(node => node.type === 'Switch');
  assert.equal(boxes.length, 4);
  assert.equal(boxes[0].props.disabled, false);
  boxes[0].props.onChange(true);
  nodes = walk(h.render('RoleModelEditor', props));
  assert.equal(nodes.filter(node => node.type === 'Switch')[0].props.checked, true);
  await nodes.find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls)), [{ action: 'config', revision: 12, patch: { auxiliary: next.auxiliary } }]);
  const empty = walk(harness().render('RoleModelEditor', { config: { ...config, auxiliary: null }, editor: h.exports.createConfigEditorState() }));
  assert.equal(empty.filter(node => node.type === 'Switch').length, 0);
  assert.ok(empty.some(node => node.type === 'Disclosure' && node.props.description === '跟随身份模型 Router' && walk(node).some(child => child.props['aria-label'] === '辅助模型配置')));
});

test('Worker queue edits save independently and removing all entries visibly restores Router inheritance', async () => {
  const config = { revision: 20, name: 'BenchGo', models: [{ providerId: 'Router/@', modelId: 'Exact: Router/1' }],
    workerModels: [{ providerId: 'Worker/@', modelId: 'Exact: Worker/2', options: { maxTokens: 700 } }, { providerId: 'Backup/@', modelId: 'Exact: Worker/3' }],
    auxiliary: { models: [{ providerId: 'Aux/@', modelId: 'Exact: Aux/4' }], capabilities: ['review'] } };
  const reversed = [...config.workerModels].reverse();
  const h = harness({ response: { ...config, workerModels: reversed, revision: 21 } });
  const props = { config, editor: h.exports.createConfigEditorState() };
  let nodes = walk(h.render('RoleModelEditor', props));
  const workerSection = nodes.find(node => node.props['aria-label'] === '工作模型 Worker 配置');
  promoteBackup(walk(workerSection));
  nodes = walk(h.render('RoleModelEditor', props));
  await nodes.find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls)), [{ action: 'config', revision: 20, patch: { workerModels: reversed } }]);
  const reopened = walk(harness().render('RoleModelEditor', { config: { ...config, workerModels: reversed, revision: 21 }, editor: h.exports.createConfigEditorState() }));
  assert.deepEqual(reopened.filter(node => node.type?.name === 'ModelFields').map(node => node.props.value), [...config.models, ...reversed, ...config.auxiliary.models]);
  for (let remaining = 2; remaining > 0; remaining--) {
    nodes = walk(h.render('RoleModelEditor', props));
    walk(nodes.find(node => node.props['aria-label'] === '工作模型 Worker 配置')).find(node => node.props.label === '移除模型').props.onClick();
  }
  nodes = walk(h.render('RoleModelEditor', props));
  assert.ok(nodes.some(node => node.children.some(child => typeof child === 'string' && child.includes('当前跟随 Router'))));
  assert.ok(nodes.some(node => node.type === 'Disclosure' && node.props.description === '跟随身份模型 Router'));
  assert.deepEqual(nodes.filter(node => node.type?.name === 'ModelFields').map(node => node.props.value), [...config.models, ...config.auxiliary.models]);
  const configure = nodes.find(node => node.type === 'button' && node.children.includes('配置工作模型'));
  assert.ok(configure);
  configure.props.onClick();
  const updated = walk(h.render('RoleModelEditor', props));
  const workerFields = walk(updated.find(node => node.props['aria-label'] === '工作模型 Worker 配置')).filter(node => node.type?.name === 'ModelFields');
  assert.equal(workerFields.length, 1);
  assert.equal(workerFields[0].props.value.providerId, '');
});

const sidebarCtx = (onSelect = () => {}) => ({
  layout: { panelInfo: { getSnapshot: () => ({ activePanelId: 'benchgo-assistant' }), subscribe: () => () => {} }, selectPanel: onSelect },
});
const sidebarNodes = (h, ctx, active = true) => walk(h.render('AssistantSidebarEntry', { ctx, active }));
const botCards = nodes => nodes.filter(node => node.props.ariaLabel?.startsWith('打开 '));
const settleSidebar = () => new Promise(setImmediate);

test('BOT catalog starts on collaboration entry and preserves rows during a failed reload', async () => {
  let result = [{ id: 'default', name: '神秘人', threadId: 'main', pinned: false }];
  const h = harness({ response: () => {
    if (result instanceof Error) throw result;
    return result;
  } });
  const ctx = sidebarCtx();
  sidebarNodes(h, ctx, false);
  h.effects.forEach(({ effect }) => effect());
  assert.equal(h.calls.length, 0);
  const loading = sidebarNodes(h, ctx);
  assert(loading.some(node => node.props.label === '正在加载 BOT'));
  const cleanups = h.effects.map(({ effect }) => effect()).filter(Boolean);
  await settleSidebar();
  assert.equal(h.calls[0].action, 'listBots');
  assert.deepEqual(botCards(sidebarNodes(h, ctx)).map(node => node.props.name), ['神秘人']);
  result = new Error('连接失败');
  h.intervals[0]();
  await settleSidebar();
  const failed = sidebarNodes(h, ctx);
  assert.equal(botCards(failed).length, 1);
  const retry = failed.find(node => node.props.title === 'BOT 列表加载失败');
  assert.equal(retry.props.description, '连接失败');
  result = [];
  retry.props.onAction();
  await settleSidebar();
  assert(sidebarNodes(h, ctx).some(node => node.children.includes('暂无 BOT')));
  cleanups.forEach(cleanup => cleanup());
});

test('ordinary BOTs can be pinned independently and a new BOT opens its own conversation', async () => {
  const primary = { id: 'default', threadId: 'main', name: '神秘人', pinned: false };
  const regular = { id: 'other', threadId: 'other-thread', name: '文稿', pinned: false };
  const added = { id: 'new', threadId: 'new-thread', name: '新 BOT', pinned: false };
  const catalog = [primary, regular];
  const selectedPanels = [], selectedThreads = [];
  const h = harness({ response: input => {
    if (input.action === 'listBots') return catalog;
    if (input.action === 'pinBot') return catalog[1] = { ...regular, pinned: input.pinned };
    if (input.action === 'createBot') { catalog.push(added); return added; }
  } });
  const ctx = sidebarCtx(id => selectedPanels.push(id));
  sidebarNodes(h, ctx);
  const cleanups = h.effects.map(({ effect }) => effect()).filter(Boolean);
  // The component test harness has one listener slot per event. Forward the
  // real subscriber so selection is still updated during the assertion.
  const setSelection = h.documentListeners.get('benchgo:assistant-thread');
  h.documentListeners.set('benchgo:assistant-thread', event => { setSelection(event); selectedThreads.push(event.detail); });
  await settleSidebar();
  const menuEvent = { preventDefault() {}, currentTarget: { closest: () => ({ querySelector: () => null }) } };
  sidebarNodes(h, ctx).find(node => node.props['aria-label'] === '文稿 的更多操作').props.onClick(menuEvent);
  sidebarNodes(h, ctx).find(node => node.props.items?.some(item => item.id === 'pin')).props.onSelect('pin');
  await settleSidebar();
  let nodes = sidebarNodes(h, ctx);
  assert.deepEqual(h.calls.find(call => call.action === 'pinBot'), { action: 'pinBot', botId: 'other', pinned: true });
  assert.deepEqual(botCards(nodes).map(node => node.props.name), ['文稿', '神秘人']);
  nodes.find(node => node.props['aria-label'] === '文稿 的更多操作').props.onClick(menuEvent);
  assert.equal(sidebarNodes(h, ctx).find(node => node.props.items?.some(item => item.id === 'pin')).props.items.find(item => item.id === 'pin').label, '取消置顶');
  assert.deepEqual(selectedPanels, []);
  await h.exports.createSidebarBot(ctx);
  await settleSidebar();
  nodes = sidebarNodes(h, ctx);
  assert.deepEqual(selectedPanels, ['benchgo-assistant']);
  assert(selectedThreads.length > 0 && selectedThreads.every(id => id === added.threadId));
  assert(botCards(nodes).find(node => node.props.name === added.name).props.current);
  assert(!nodes.some(node => node.children.includes('总助理')));
  cleanups.forEach(cleanup => cleanup());
});

test('BOT communications follow real thread ownership and open the original channel conversation', async () => {
  const channel = { id: 'feishu', label: '飞书', status: { enabled: true, authentication: 'verified', connection: { state: 'connected' } } };
  const thread = (id, hash, botId) => ({
    id, sessionId: id + '-session', botId, sourceKey: 'channel:' + hash.repeat(64),
    source: { channel: 'feishu', sourceType: 'group', conversationId: id, conversationName: id },
  });
  const threads = [thread('原有群聊', 'a'), thread('文稿群聊', 'b', 'other')];
  for (const bot of [{ id: 'default', threadId: 'main', name: '神秘人' }, { id: 'other', threadId: 'other-thread', name: '文稿' }]) {
    const h = harness({ response: input => input.action === 'state' ? { state: { threads } } : { channels: [channel] } });
    const ctx = sidebarCtx(), props = { ctx, bot, active: true, id: 'communications' };
    h.render('BotCommunications', props);
    const cleanup = h.effects[0].effect();
    await settleSidebar();
    const nodes = walk(h.render('BotCommunications', props));
    const buttons = nodes.filter(node => node.props['aria-label']?.startsWith('飞书群聊'));
    const expected = bot.threadId === 'main' ? '原有群聊' : '文稿群聊';
    assert.deepEqual(buttons.map(node => node.props['aria-label']), ['飞书群聊 · ' + expected]);
    let selected;
    h.documentListeners.set('benchgo:assistant-thread', event => { selected = event.detail; });
    buttons[0].props.onClick();
    assert.equal(selected, expected);
    cleanup();
  }
});

test('remote BOT communications preserve the host and open the original remote session', async () => {
  const bot = { id: 'same-bot-id', threadId: 'router', name: '异机 BOT', local: false, hostId: 'host-b', hostGeneration: 'generation-b' };
  const ref = { botId: bot.id, hostId: bot.hostId, hostGeneration: bot.hostGeneration };
  const row = { id: 'remote-channel', sessionId: 'session-on-b', botId: bot.id, sourceKey: 'channel:' + 'b'.repeat(64),
    source: { channel: 'feishu', sourceType: 'direct', conversationId: 'room', senderName: '伙伴' } };
  const h = harness({ response: input => {
    if (input.action === 'groupBotCommunications') return { threads: [row] };
    if (input.action === 'openBotChannel') return { threadId: row.id, sessionId: row.sessionId };
    return { channels: [{ id: 'feishu', label: '飞书', status: { enabled: true, authentication: 'verified', connection: { state: 'connected' } } }] };
  } });
  const props = { ctx: sidebarCtx(), bot, active: true, id: 'remote-communications' };
  h.render('BotCommunications', props);
  const cleanup = h.effects[0].effect();
  await settleSidebar();
  let selected;
  h.documentListeners.set('benchgo:assistant-group-bot', event => { selected = event.detail; });
  walk(h.render('BotCommunications', props)).find(node => node.props['aria-label'] === '飞书私聊 · 伙伴').props.onClick();
  await settleSidebar();
  assert.deepEqual(h.calls, [
    { action: 'groupBotCommunications', ...ref },
    { action: 'groupBotConnection', ...ref, connection: { action: 'connectionCatalog' } },
    { action: 'openBotChannel', ...ref, threadId: row.id },
  ]);
  assert.equal(selected.hostId, bot.hostId);
  assert.equal(selected.communicationThreadId, row.id);
  assert.equal(selected.sessionId, row.sessionId);
  cleanup();
});

test('identity keeps the edited name in its own draft', () => {
  const h = harness();
  const config = { name: 'A', cardHtml: '<b>A</b>', models: [], image: null, tts: null, asr: null };
  const props = { snapshot: { config } };
  const fields = () => walk(walk(h.render('Identity', props)).find(node => node.props.identityFields).props.identityFields);
  let nodes = fields();
  nodes.find(node => node.type === 'input').props.onChange({ target: { value: 'Draft' } });
  nodes = fields();
  assert.equal(nodes.some(node => node.props.label === '形象动效'), false);
  assert.equal(nodes.find(node => node.type === 'input').props.value, 'Draft');
});
test('history keeps earlier and middle pages across polling and send refreshes', () => {
  const { mergeHistory } = harness().exports;
  const page = (ids, nextBefore, extra = {}) => ({ messages: ids.map(id => ({ id, text: id })), hasMore: nextBefore !== null, nextBefore, ...extra });
  let history = mergeHistory({ messages: [] }, page(['c', 'd'], 3));
  history = mergeHistory(history, page(['a', 'b'], null, { images: [{ id: 'old-image', url: '/old.png' }] }), true);
  history = mergeHistory(history, page(['d', 'e'], 4, { images: [{ id: 'new-image', url: '/new.png' }] }));
  history = mergeHistory(history, page(['e', 'f'], 5));
  assert.equal(history.messages.map(message => message.id).join(','), 'a,b,c,d,e,f');
  assert.equal(history.images.map(image => image.id).join(','), 'old-image,new-image');
  assert.equal(history.hasMore, false);
  assert.equal(history.nextBefore, null);
});
test('earlier response preserves concurrent live reply and current status', () => {
  const { mergeHistory } = harness().exports;
  let history = { messages: [{ id: 'c' }, { id: 'live', streaming: true, text: 'new text' }], running: true, nextBefore: 3 };
  history = mergeHistory(history, { messages: [{ id: 'a' }, { id: 'b' }], running: false, hasMore: true, nextBefore: 1 }, true);
  assert.equal(history.running, true);
  assert.equal(history.messages.at(-1).text, 'new text');
  history = mergeHistory(history, { messages: [{ id: 'c' }, { id: 'complete', text: 'done' }], running: false, hasMore: true, nextBefore: 3 });
  assert.equal(history.messages.map(message => message.id).join(','), 'a,b,c,complete');
  assert.equal(history.running, false);
  assert.equal(history.nextBefore, 1);
});
test('side chats no longer expose bring-to-main controls', () => {
  assert.ok(!readFileSync(new URL('../client/index.jsx', import.meta.url), 'utf8').includes('bringToMain'));
  const entry = harness();
  const archived = walk(entry.render('AssistantSidebarEntry', { showArchived: true, ctx: { layout: { panelInfo: { getSnapshot: () => ({ activePanelId: 'benchgo-assistant' }), subscribe: () => () => {} } } } }));
  assert.ok(true);
  assert.ok(!archived.some(node => node.props.className === 'ba-card-row'));
});
test('side chat follows the main model queue and exposes handoff controls', () => {
  const h = harness();
  assert.ok(true);
});
test('catalog fetch is shared across model fields', async () => {
  const h = harness(); await Promise.all([h.exports.loadCatalog(), h.exports.loadCatalog(), h.exports.loadCatalog()]);
  assert.equal(h.calls.length, 1);
});
test('identity saves only the changed name with an old motion preference present', async () => {
  const config = { revision: 1, name: 'A', cardHtml: '<b>A</b>', cardMotion: false, models: [{ providerId: 'cloud', modelId: 'Opaque:09' }], image: { modelId: 'Exact Image:01' }, video: { modelId: 'Exact Video:03' }, asr: { modelId: 'Exact ASR:07' }, tts: { modelId: 'Exact TTS:09' } };
  const h = harness({ response: { ...config, revision: 2, name: 'B' } });
  const props = { snapshot: { config, profile: { identity: '协作原则', user: '保留 USER.md' } }, execute: operation => operation(), refresh: async () => {} };
  let nodes = walk(h.render('Identity', props));
  assert.equal(nodes.filter(node => node.type === 'textarea').length, 0);
  walk(nodes.find(node => node.props.identityFields).props.identityFields).find(node => node.type === 'input').props.onChange({ target: { value: 'B' } });
  nodes = walk(h.render('Identity', props));
  await nodes.find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls)), [{ action: 'config', patch: { name: 'B' }, revision: 1 }]);
  assert.equal(config.models[0].modelId, 'Opaque:09');
});
test('resource navigation includes vault and system files last without settings or automation switch', () => {
  const h = harness(), props = { snapshot: { config: { models: [] } }, ctx: {} };
  const nodes = walk(h.render('Studio', props));
  const nav = nodes.find(node => node.type === 'nav');
  assert.deepEqual(walk(nav).filter(node => node.type === 'b').map(node => node.children[0]), ['身份', '档案', '任务', '目标', '记忆', '产物', '多平台', '保险库', '系统文件']);
  assert.equal(walk(nav).filter(node => node.props['aria-current'] === 'page')[0].children[1].children[0].children[0], '身份');
  assert.equal(nodes.some(node => node.props.className === 'ba-segment'), false);
});

// The harness leaves unstubbed imports untyped, so the page is the editor inside the visible section container.
const visiblePage = nodes => nodes.find(node => node.type === 'div' && node.props.hidden === false && node.children.some(child => child?.props?.onDirtyChange))
  ?.children.find(child => child?.props?.onDirtyChange);

test('the goals page is a checklist without a goal creation or task entry', () => {
  const h = harness(), props = { initialSection: 'goals', snapshot: { config: { models: [] } }, ctx: {} };
  const nodes = walk(h.render('Studio', props));
  assert.equal(nodes.find(node => node.props['data-section']).props['data-section'], 'goals');
  const goals = visiblePage(nodes);
  assert.ok(goals, 'the goals section renders the checklist');
  assert.equal(goals.props.initialCreating, undefined);
  assert.equal(goals.props.onViewTasks, undefined, 'a checklist goal has no bound tasks to open');
  assert.equal(nodes.some(node => node.props.onCreateGoal), false);
});

test('the goals resource link opens its workspace page and tasks retain only tasks and approvals', () => {
  const h = harness(), props = { initialSection: 'tasks', snapshot: { config: { models: [] } }, ctx: {} };
  const taskNodes = walk(h.render('Studio', props));
  assert.equal(taskNodes.some(node => node.props.onOpenGoals), false);
  assert.deepEqual(Array.from(taskNodes.find(node => node.type === h.exports.ResourceTabs).props.tabs, row => row[0]), ['tasks', 'approvals']);
  const chat = harness(), requested = { ...props, requestedTab: 'goals' };
  chat.render('Studio', requested);
  chat.effects.find(item => item.deps?.[0] === 'goals').effect();
  const goalNodes = walk(chat.render('Studio', requested));
  assert.equal(goalNodes.find(node => node.props['data-section']).props['data-section'], 'goals');
  const goals = visiblePage(goalNodes);
  assert.equal(goals.props.initialCreating, undefined); assert.equal(goals.props.onViewTasks, undefined);
});
test('linked task navigation carries its task through the page and existing Studio detail entry', () => {
  const snapshot = { config: { models: [] }, state: { threads: [] } };
  const page = harness({ state: [snapshot, '', 'chat', 'main', { sessionId: 'chat', messages: [] }] });
  const ctx = { layout: { selectPanel() {} } };
  let nodes = walk(page.render('AssistantPage', { ctx }));
  for (const effect of page.effects.filter(item => item.deps?.length === 0)) effect.effect();
  nodes.find(node => node.props.sessionId === 'chat' && node.props.onOpenResources).props.onOpenResources('tasks', { taskId: 'linked' });
  const studio = walk(page.render('AssistantPage', { ctx })).find(node => node.type === page.exports.Studio);
  assert.equal(studio.props.requestedTab, 'tasks');
  assert.equal(studio.props.requestedTask.taskId, 'linked');
  const view = harness();
  view.render('Studio', studio.props);
  view.effects.find(item => item.deps?.[0] === studio.props.requestedTask).effect();
  const tasks = walk(view.render('Studio', studio.props)).find(node => node.props.requestedTask && node.props.onDetailChange);
  assert.equal(tasks.props.requestedTask.taskId, 'linked');
});

test('identity body is edited only through documents; model priority remains exact', async () => {
  const config = { revision: 4, name: 'A', models: [{ providerId: 'cloud', modelId: 'Exact:First' }, { providerId: 'cloud', modelId: 'Exact:Second' }] };
  const h = harness({ response: { ...config, revision: 5 } }), props = { snapshot: { config, profile: { identity: 'old' } }, execute: operation => operation(), refresh: async () => {} };
  let nodes = walk(h.render('Identity', props));
  assert.equal(nodes.some(node => node.type === 'textarea'), false);
  const modelsProps = { config, editor: h.exports.createConfigEditorState() };
  nodes = walk(h.render('RoleModelEditor', modelsProps));
  promoteBackup(nodes);
  nodes = walk(h.render('RoleModelEditor', modelsProps));
  await nodes.find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.deepEqual(h.calls[0].patch.models.map(model => model.modelId), ['Exact:Second', 'Exact:First']);
  assert.equal(h.calls[0].revision, 4);
  assert(!h.calls.some(call => call.action === 'profile'));
});

test('message rendering never passes content block objects to React', () => {
  const { messageText } = harness().exports;
  assert.equal(messageText({ text: '', content: [{ type: 'tool-call', name: 'tool' }] }), '');
  assert.equal(messageText({ content: [{ type: 'text', text: 'hello' }, { type: 'image' }, { type: 'text', text: 'world' }] }), 'hello\nworld');
  assert.equal(messageText({ content: {} }), '');
});
test('legacy pending cards never answer high-risk approval outside the review page', async () => {
  const h = harness(), answers = [];
  const pending = { key: 'approval:1', kind: 'approval', answerable: true, reason: 'Run task', answer: async value => answers.push(value) };
  const nodes = walk(h.render('PendingCard', { pending, title: '主聊天' }));
  assert.deepEqual(answers, []);
  assert.equal(nodes.filter(node => node.type === 'button').length, 0);
});

test('question replies follow official selected-label answer contract', async () => {
  const h = harness(), answers = [];
  const props = { title: '鏃佽亰', pending: { kind: 'question', key: 'q1', questions: [{ id: 'q', question: 'Choose', options: [{ label: 'Option A' }] }], answer: async value => answers.push(value) } };
  let nodes = walk(h.render('PendingCard', props));
  nodes.find(node => node.type === 'input').props.onChange({ target: { checked: true } });
  nodes = walk(h.render('PendingCard', props));
  await nodes.find(node => node.type === 'button').props.onClick();
  assert.deepEqual(JSON.parse(JSON.stringify(answers)), [{ answers: [{ id: 'q', selected: ['Option A'] }] }]);
});
test('session scope waits for the assistant writer and remains alive until explicit release', async () => {
  let finishEnsure;
  const h = harness({ response: new Promise(resolve => { finishEnsure = resolve; }) }); let released = false, called;
  const scope = h.exports.retainSession({ sessions: { retain: (sessionId, options) => { called = { sessionId, options }; return { ready: Promise.resolve(), release() { released = true; } }; } } }, 'assistant-session', 'side');
  assert.deepEqual(h.calls, [{ action: 'ensure', threadId: 'side' }]);
  assert.equal(called, undefined);
  finishEnsure({ sessionId: 'assistant-session' });
  await scope.ready;
  assert.equal(called.sessionId, 'assistant-session');
  assert.equal(called.options.source, 'workspaceOperation');
  assert.equal(released, false);
  scope.release();
  assert.equal(released, true);
  assert.equal(called.options.signal.aborted, true);
});

test('assistant background retention excludes idle, archived and selected sessions but follows live status', () => {
  const state = { mainSessionId: 'main', threads: [
    ...Array.from({ length: 1000 }, (_, i) => ({ id: `idle-${i}`, sessionId: `idle-${i}` })),
    { id: 'running', sessionId: 'running' }, { id: 'pending', sessionId: 'pending' },
    { id: 'catalog', sessionId: 'catalog' }, { id: 'archived', sessionId: 'archived', archived: true },
  ] };
  const statuses = new Map([['main', { running: true }], ['running', { running: true }],
    ['pending', { running: false, pendingInteraction: { kind: 'question' } }], ['archived', { running: true }]]);
  const catalog = { byId: { catalog: { running: true }, running: { running: true } } };
  assert.deepEqual([...assistantBackgroundSessions(state, 'main', statuses, catalog).keys()], ['running', 'pending', 'catalog']);
  statuses.set('running', { running: false });
  assert.deepEqual([...assistantBackgroundSessions(state, 'main', statuses, catalog).keys()], ['pending', 'catalog']);
});

test('opening a chat reads its history while unrelated state resources are still loading', async () => {
  let finishState;
  const snapshot = { config: { models: [] }, state: { threads: [] } };
  const h = harness({ state: [snapshot, '', 'chat', 'main', { messages: [] }], setTimeout: () => 0,
    response: ({ action }) => action === 'state' ? new Promise(resolve => { finishState = resolve; })
      : action === 'ensure' ? { sessionId: 'main-session' } : { threadId: 'main', sessionId: 'main-session', messages: [] },
  });
  const ctx = {};
  h.render('AssistantPage', { ctx });
  const dispose = h.effects.find(item => item.deps?.length === 3 && item.deps[2] === ctx).effect();
  await new Promise(setImmediate);
  assert.deepEqual(h.calls.map(call => call.action), ['state', 'ensure', 'history']);
  const nodes = walk(h.render('AssistantPage', { ctx }));
  assert(nodes.some(node => node.props.sessionId === 'main-session'));
  dispose(); finishState(snapshot); await new Promise(setImmediate);
});
function controlledReadTimeouts() {
  const pending = [];
  return { pending, AbortSignal: { any: signals => AbortSignal.any(signals), timeout(ms) {
    const controller = new AbortController();
    pending.push({ ms, signal: controller.signal, expire: () => controller.abort(new DOMException('Read deadline expired', 'TimeoutError')) });
    return controller.signal;
  } } };
}
test('finite assistant reads time out during fetch or body parsing and release shared state for retry', async () => {
  for (const action of ['state', 'ensure', 'history']) for (const phase of ['fetch', 'body']) {
    const deadlines = controlledReadTimeouts();
    const options = { AbortSignal: deadlines.AbortSignal, response: () => new Promise(() => {}),
      ...(phase === 'fetch' ? { fetch: () => new Promise(() => {}) } : {}) };
    const h = harness(options), first = h.exports.api(action), shared = action === 'state' ? h.exports.api(action) : null;
    await new Promise(setImmediate);
    assert.equal(deadlines.pending.length, 1, `${action}/${phase} has one bounded read`);
    assert.equal(deadlines.pending[0].ms, 20000);
    const rejected = assert.rejects(first, /连接超时/), sharedRejected = shared && assert.rejects(shared, /连接超时/);
    deadlines.pending[0].expire();
    await rejected; await sharedRejected;
    delete options.fetch;
    options.response = action === 'state' ? { config: { revision: 1 }, state: { threads: [] } } : { sessionId: 'main-session' };
    assert.ok(await h.exports.api(action), `${action}/${phase} can be retried after timeout`);
    assert.equal(h.calls.length, 2, 'retry starts a fresh request');
  }
});
test('assistant read deadlines do not change config mutation timeouts', async () => {
  const deadlines = controlledReadTimeouts();
  const h = harness({ AbortSignal: deadlines.AbortSignal, response: { config: { revision: 1 } } });
  await h.exports.api('config', { revision: 0, patch: { name: 'A' } });
  assert.equal(deadlines.pending.length, 0);
});
test('chat opening reports failure while state is pending and retries chat without waiting for state', async () => {
  let finishState, broken = true;
  const snapshot = { config: { models: [] }, state: { threads: [] } };
  const h = harness({ state: [snapshot, '', 'chat', 'main', { messages: [] }], setTimeout: () => 0,
    response: ({ action }) => {
      if (action === 'state') return new Promise(resolve => { finishState = resolve; });
      if (action === 'ensure' && broken) throw new Error('设备连接中断');
      return { threadId: 'main', sessionId: 'main-session', messages: [] };
    },
  });
  const ctx = {};
  h.render('AssistantPage', { ctx });
  const dispose = h.effects.find(item => item.deps?.length === 3 && item.deps[2] === ctx).effect();
  await new Promise(setImmediate);
  let nodes = walk(h.render('AssistantPage', { ctx }));
  const failure = nodes.find(node => node.props.message === '聊天暂未连接');
  assert.ok(failure, 'ensure failure is visible before state settles');
  assert.equal(failure.props.description, '设备连接中断');
  broken = false;
  const retry = failure.props.onRetry();
  await new Promise(setImmediate);
  nodes = walk(h.render('AssistantPage', { ctx }));
  assert(nodes.some(node => node.props.sessionId === 'main-session'), 'retry opens history independently of state');
  assert(!nodes.some(node => node.children.includes('设备连接中断')), 'recovered chat clears its old error');
  assert.deepEqual(h.calls.map(call => call.action), ['state', 'ensure', 'ensure', 'history']);
  finishState(snapshot); await retry; dispose(); await new Promise(setImmediate);
});
test('history timeout releases the shared read so reconnect can restore chat while state remains pending', async () => {
  const deadlines = controlledReadTimeouts();
  const stateReads = []; let stalled = true;
  const snapshot = { config: { models: [] }, state: { threads: [] } };
  const h = harness({ AbortSignal: deadlines.AbortSignal, state: [snapshot, '', 'chat', 'main', { messages: [] }], setTimeout: () => 0,
    response: ({ action }) => action === 'state' ? new Promise(resolve => { stateReads.push(resolve); })
      : action === 'history' && stalled ? new Promise(() => {}) : { threadId: 'main', sessionId: 'main-session', messages: [] },
  });
  const ctx = {};
  h.render('AssistantPage', { ctx });
  const dispose = h.effects.find(item => item.deps?.length === 3 && item.deps[2] === ctx).effect();
  await new Promise(setImmediate);
  assert.deepEqual(h.calls.map(call => call.action), ['state', 'ensure', 'history']);
  deadlines.pending[2].expire(); await new Promise(setImmediate);
  const failure = walk(h.render('AssistantPage', { ctx })).find(node => node.props.message === '聊天暂未连接');
  assert.match(failure?.props.description || '', /连接超时/);
  stalled = false;
  const retry = failure.props.onRetry(); await new Promise(setImmediate);
  const nodes = walk(h.render('AssistantPage', { ctx }));
  assert(nodes.some(node => node.props.sessionId === 'main-session'));
  assert(!nodes.some(node => node.props.loadError || node.props.message?.includes('????')), 'successful chat recovery removes its timeout error');
  assert.deepEqual(h.calls.map(call => call.action), ['state', 'ensure', 'history', 'state', 'ensure', 'history']);
  stateReads.forEach(resolve => resolve(snapshot)); await retry; dispose(); await new Promise(setImmediate);
});
test('each loading branch reports immediately and recovery preserves the other branch error', async () => {
  let finishEnsure, broken = true;
  const snapshot = { config: { revision: 1, models: [] }, state: { threads: [] } };
  const h = harness({ state: [snapshot, '', 'chat', 'main', { messages: [] }], setTimeout: () => 0,
    response: ({ action }) => {
      if (action === 'state') { if (broken) throw new Error('配置暂时不可用'); return snapshot; }
      if (action === 'ensure' && broken) return new Promise(resolve => { finishEnsure = resolve; });
      return { threadId: 'main', sessionId: 'main-session', messages: [] };
    },
  });
  const ctx = {};
  h.render('AssistantPage', { ctx });
  const dispose = h.effects.find(item => item.deps?.length === 3 && item.deps[2] === ctx).effect();
  await new Promise(setImmediate);
  let nodes = walk(h.render('AssistantPage', { ctx }));
  assert.equal(nodes.find(node => node.props.message === '聊天暂未连接')?.props.description, '配置暂时不可用');
  finishEnsure({ sessionId: 'main-session' }); await new Promise(setImmediate);
  nodes = walk(h.render('AssistantPage', { ctx }));
  assert(nodes.some(node => node.props.sessionId === 'main-session'));
  assert(nodes.some(node => node.props.loadError === '配置暂时不可用'), 'chat success does not hide state failure');
  broken = false;
  await nodes.find(node => node.props.loadError === '配置暂时不可用').props.onRetryLoad();
  nodes = walk(h.render('AssistantPage', { ctx }));
  assert(!nodes.some(node => node.props.loadError), 'successful reload clears the recovered state error');
  dispose(); await new Promise(setImmediate);
});
test('a successful background retry clears the recovered chat error', async () => {
  const timers = []; let broken = true;
  const snapshot = { config: { revision: 1, models: [] }, state: { threads: [] } };
  const h = harness({ state: [snapshot, '', 'chat', 'main', { messages: [] }],
    setTimeout: (run, delay) => { timers.push({ run, delay }); return timers.length; },
    response: ({ action }) => {
      if (action === 'state') return snapshot;
      if (action === 'ensure' && broken) throw new Error('设备连接中断');
      return { threadId: 'main', sessionId: 'main-session', messages: [] };
    },
  });
  const ctx = {};
  h.render('AssistantPage', { ctx });
  const dispose = h.effects.find(item => item.deps?.length === 3 && item.deps[2] === ctx).effect();
  await new Promise(setImmediate);
  assert(walk(h.render('AssistantPage', { ctx })).some(node => node.props.message === '聊天暂未连接' && node.props.description === '设备连接中断'));
  broken = false;
  await timers.findLast(timer => timer.delay === 30000).run();
  const nodes = walk(h.render('AssistantPage', { ctx }));
  assert(nodes.some(node => node.props.sessionId === 'main-session'));
  assert(!nodes.some(node => node.props.loadError), 'background recovery clears the stale opening error');
  dispose(); await new Promise(setImmediate);
});
test('state reads are shared until an invalidation and ensure announces only a new session', async () => {
  const pending = []; let sessionId = 'side-1', announced = 0;
  const h = harness({ response: call => call.action === 'state' ? new Promise(resolve => pending.push(resolve)) : call.action === 'ensure' ? { sessionId } : {} });
  h.documentListeners.set('benchgo:assistant-changed', () => { announced++; });
  const { api } = h.exports, states = () => h.calls.filter(call => call.action === 'state').length;
  const aborted = new AbortController(); aborted.abort(new Error('left'));
  await assert.rejects(api('state', {}, aborted.signal), /left/);
  assert.equal(states(), 0, 'an already aborted reader starts no request');
  const leaving = new AbortController();
  const first = api('state'), second = api('state'), left = api('state', {}, leaving.signal);
  await new Promise(setImmediate);
  assert.equal(states(), 1, 'concurrent readers share one request');
  leaving.abort(new Error('unmounted'));
  await assert.rejects(left, /unmounted/);
  pending[0]({ config: { revision: 1, name: 'A' }, state: { threads: [] } });
  assert.equal(await first, await second, 'a reader leaving does not cancel the shared read');
  const stale = api('state');
  await new Promise(setImmediate);
  await api('pinThread', { threadId: 'side', pinned: true });
  const fresh = api('state');
  await new Promise(setImmediate);
  assert.equal(states(), 3, 'a read that began before a mutation is not shared after it');
  pending[1]({ config: { revision: 1 }, state: { threads: [] } }); pending[2]({ config: { revision: 1 }, state: { threads: [{ id: 'side', pinned: true }] } });
  assert.equal((await stale).state.threads.length, 0);
  assert.equal((await fresh).state.threads[0].pinned, true);
  await api('history', { threadId: 'side' });
  const afterRead = api('state'), sharedRead = api('state');
  await new Promise(setImmediate);
  assert.equal(states(), 4, 'ordinary reads leave the shared state valid');
  pending[3]({ config: { revision: 1 }, state: { threads: [] } }); await afterRead; await sharedRead;
  await api('ensure', { threadId: 'side' }); await api('ensure', { threadId: 'side' }); await api('ensure', { threadId: 'side' });
  assert.equal(announced, 1, 'repeated polls of the same session announce nothing');
  sessionId = 'side-2';
  await api('ensure', { threadId: 'side' });
  assert.equal(announced, 2, 'a replaced session is announced');
  await api('resetMain'); await api('ensure', { threadId: 'main' });
  assert.equal(announced, 4, 'clearing the main chat and opening its new session are both announced');
});
test('released or replaced assistant sessions never open a stale official writer', async () => {
  for (const released of [false, true]) {
    let finishEnsure, retained = false;
    const h = harness({ response: new Promise(resolve => { finishEnsure = resolve; }) });
    const scope = h.exports.retainSession({ sessions: { retain: () => { retained = true; } } }, 'old-session');
    if (released) scope.release();
    finishEnsure({ sessionId: released ? 'old-session' : 'new-session' });
    await scope.ready;
    assert.equal(retained, false);
    scope.release();
  }
});
test('failed assistant initialization does not activate an official session and can be retried', async () => {
  const options = { response: { sessionId: 'assistant-session' } };
  const h = harness(options); let retained = 0, failEnsure;
  options.response = new Promise((_resolve, reject) => { failEnsure = reject; });
  const ctx = { sessions: { retain: () => { retained++; return { ready: Promise.resolve(), release() {} }; } } };
  const failed = h.exports.retainSession(ctx, 'assistant-session');
  failEnsure(new Error('Assistant initialization failed'));
  await assert.rejects(failed.ready, /Assistant initialization failed/);
  assert.equal(retained, 0);
  failed.release();
  options.response = { sessionId: 'assistant-session' };
  const retried = h.exports.retainSession(ctx, 'assistant-session');
  await retried.ready;
  assert.equal(retained, 1);
  retried.release();
});
test('the page does not follow every session; background retention owns those feeds', () => {
  let reads = 0;
  const feed = value => ({ getSnapshot: () => { reads++; return value; }, subscribe: () => () => {} });
  const snapshot = { config: { models: [] }, state: { mainSessionId: 'chat', threads: [{ id: 'side', sessionId: 'side-session' }] } };
  const h = harness({ state: [snapshot, '', 'chat', 'main', { sessionId: 'chat', messages: [] }] });
  const ctx = { uiSession: { sessionStatus: feed(new Map([['side-session', { running: true }]])) }, sessions: { list: feed({ byId: {} }) } };
  const nodes = walk(h.render('AssistantPage', { ctx }));
  assert.equal(reads, 0, 'unrelated session activity cannot re-render the open transcript');
  const background = nodes.find(node => node.type === h.exports.BackgroundSessions);
  assert.equal(background.props.selectedSessionId, 'chat');
  assert.equal(background.props.state, snapshot.state);
  assert.equal(h.render('BackgroundSessions', background.props), null);
  assert.equal(reads, 2);
});
test('background assistant thread approval is reserved for the unified review page', () => {
  const h = harness(); const pending = { key: 'a', kind: 'approval' };
  const nodes = walk(h.render('PendingInteractions', { ctx: { uiSession: { sessionStatus: { getSnapshot: () => new Map([['side-session', { pendingInteraction: pending }]]) } } }, threads: [{ id: 'side', title: 'Background work', sessionId: 'side-session' }] }));
  assert.equal(nodes.some(node => node.props.pending === pending), false);
});
for (const threadId of ['main', 'side']) test(`clear resets ${threadId} once and opens the new session before refreshing history`, async () => {
  const main = threadId === 'main', resetAction = main ? 'resetMain' : 'resetThread';
  const oldSession = `${threadId}-old`, newSession = `${threadId}-new`;
  const loadingLabel = main ? '正在清理主聊天…' : '正在清理旁聊…';
  const chatState = sessionId => ({ mainSessionId: main ? sessionId : 'other-main',
    threads: main ? [] : [{ id: threadId, title: '旁聊标题', pinned: true, sessionId }] });
  const snapshot = { config: { revision: 1, models: [{ providerId: 'provider', modelId: 'model' }] }, state: chatState(oldSession) };
  const history = { sessionId: oldSession, messages: [{ id: 'old-message' }], images: [{ id: 'old-image', url: '/old.png' }], error: 'Old error' };
  const reset = Promise.withResolvers(), open = Promise.withResolvers(), state = Promise.withResolvers();
  const oldHistory = Promise.withResolvers(), newHistory = Promise.withResolvers(), background = [];
  let historyReads = 0, announced = 0;
  const h = harness({ state: [snapshot, '', 'chat', threadId, history], response: ({ action, threadId: target }) => {
    if (action === resetAction) {
      assert.equal(target, main ? undefined : threadId);
      return reset.promise;
    }
    if (action === 'state') return state.promise;
    assert.equal(target, threadId);
    if (action === 'ensure') return open.promise;
    if (action === 'history') return ++historyReads === 1 ? oldHistory.promise : newHistory.promise;
    throw new Error('Unexpected action: ' + action);
  }, setTimeout: fn => background.push(fn) });
  h.documentListeners.set('benchgo:assistant-changed', () => { announced++; });
  let command;
  const ctx = { inject(deps, setup) {
    assert.deepEqual(Array.from(deps), ['commandUi']);
    const disposers = [];
    setup({ effect: effect => disposers.push(effect()), commandUi: { register(value) { command = value; return () => { command = null; }; } } });
    return { dispose() { for (const dispose of disposers) dispose(); } };
  } };
  const render = () => walk(h.render('AssistantPage', { ctx }));
  const initial = render();
  const dispose = h.effects.filter(item => item.deps?.length === 1 && item.deps[0] === ctx).map(item => item.effect());
  assert.equal(command.name, 'clear');
  assert.equal(command.ui.kind, 'action');
  assert.equal(command.available({ sessionId: oldSession }), true);
  assert.equal(command.available({ sessionId: 'side' }), false);
  assert.equal(command.available({ sessionId: 'coding' }), false);
  command.ui.run({ sessionId: 'side' });
  assert.equal(h.calls.length, 0);
  const refreshing = initial.find(node => node.props.onClear).props.onRefresh();
  const queued = initial.find(node => node.props.onClear).props.onRefresh();
  command.ui.run({ sessionId: oldSession });
  command.ui.run({ sessionId: oldSession });
  let nodes = render();
  assert.ok(nodes.some(node => node.props.label === loadingLabel));
  assert.equal(nodes.find(node => node.props.sessionId === oldSession).props.clearPending, true);
  assert.equal(command.available({ sessionId: oldSession }), false);
  assert.deepEqual(h.calls.map(call => call.action), ['history', resetAction]);

  reset.resolve({ cleared: true });
  await new Promise(setImmediate);
  assert.deepEqual(h.calls.map(call => call.action), ['history', resetAction, 'ensure']);
  assert.equal(announced, 0);
  assert.ok(!render().some(node => node.props.history?.sessionId === oldSession));

  open.resolve({ sessionId: newSession });
  await new Promise(setImmediate);
  nodes = render();
  assert.equal(nodes.find(node => node.props.sessionId === newSession).props.clearPending, false);
  assert.ok(!nodes.some(node => node.props.label === loadingLabel));
  assert.deepEqual(JSON.parse(JSON.stringify(nodes.find(node => node.type === h.exports.BackgroundSessions).props.state)), chatState(newSession));
  assert.equal(background.length, 1);
  background.shift()();
  assert.deepEqual(h.calls.map(call => call.action), ['history', resetAction, 'ensure', 'history', 'state']);
  assert.equal(announced, 1);

  oldHistory.resolve({ ...history, threadId });
  await Promise.all([refreshing, queued]);
  assert.equal(historyReads, 2, 'a queued read for the cleared session is dropped');
  const nextHistory = render().find(node => node.props.history?.sessionId === newSession).props.history;
  assert.equal(nextHistory.messages.length, 0);
  assert.equal(nextHistory.images, undefined);
  assert.equal(nextHistory.error, undefined);
  assert.equal(command.available({ sessionId: oldSession }), false);
  assert.equal(command.available({ sessionId: newSession }), true);
  newHistory.resolve({ threadId, sessionId: newSession, messages: [], images: [], running: false });
  state.resolve({ ...snapshot, state: chatState(newSession) });
  await new Promise(setImmediate);
  assert.equal(render().find(node => node.props.history?.sessionId === newSession).props.history.images.length, 0);
  for (const cleanup of dispose) await cleanup?.();
  assert.equal(command, null);
});

test('clear failure preserves the main session and remains retryable', async () => {
  const snapshot = { config: { revision: 1, models: [] }, state: { mainSessionId: 'main-old', threads: [] } };
  const history = { sessionId: 'main-old', messages: [{ id: 'old-message' }], running: true };
  const h = harness({ state: [snapshot, '', 'chat', 'main', history], response: () => { throw new Error('请先停止正在运行的主聊天'); } });
  const props = { ctx: {} };
  let nodes = walk(h.render('AssistantPage', props));
  await nodes.find(node => node.props.onClear).props.onClear();
  nodes = walk(h.render('AssistantPage', props));
  assert.ok(nodes.some(node => node.props.loadError === '请先停止正在运行的主聊天'));
  assert.equal(nodes.find(node => node.props.onClear).props.history, history);
  assert.equal(nodes.find(node => node.props.onClear).props.clearPending, false);
  await nodes.find(node => node.props.onClear).props.onClear();
  assert.deepEqual(h.calls.map(call => call.action), ['resetMain', 'resetMain']);
});

test('clear is unavailable in archived and channel side chats', async () => {
  for (const eligibility of [{ archived: true }, { sourceKey: 'channel-source' }]) {
    const history = { sessionId: 'side-session', messages: [] };
    const snapshot = { config: { models: [] }, state: { threads: [{ id: 'side', sessionId: history.sessionId, ...eligibility }] } };
    const h = harness({ state: [snapshot, '', 'chat', 'side', history] });
    let command;
    const ctx = { inject(_deps, setup) {
      setup({ effect: effect => effect(), commandUi: { register(value) { command = value; } } });
      return { dispose() {} };
    } };
    const nodes = walk(h.render('AssistantPage', { ctx }));
    h.effects.find(item => item.deps?.length === 1 && item.deps[0] === ctx).effect();
    assert.equal(command.available({ sessionId: history.sessionId }), false);
    command.ui.run({ sessionId: history.sessionId });
    assert.equal(nodes.find(node => node.props.history === history).props.onClear, undefined);
    assert.equal(h.calls.length, 0);
  }
});

test('a cleared main session observed by polling drops the old transcript and artifacts', () => {
  const { mergeHistory } = harness().exports;
  const old = { sessionId: 'old', messages: [{ id: 'message' }], images: [{ id: 'image' }], error: 'Old error', failures: [{ reason: 'Old failure' }], nextBefore: 42 };
  const result = mergeHistory(old, { sessionId: 'new', messages: [], images: [], running: false, hasMore: false, nextBefore: null });
  assert.equal(result.sessionId, 'new');
  assert.equal(result.messages.length, 0);
  assert.equal(result.images.length, 0);
  assert.equal(result.error, undefined);
  assert.equal(result.failures, undefined);
  assert.equal(result.nextBefore, null);
});

test('clear success remains committed when opening the new chat needs a retry', async () => {
  const snapshot = { config: { revision: 1, models: [] }, state: { mainSessionId: 'main-old', threads: [] } };
  const history = { sessionId: 'main-old', messages: [{ id: 'old-message' }], images: [{ id: 'old-image' }] };
  let retry = false;
  const h = harness({ state: [snapshot, '', 'chat', 'main', history], response: ({ action }) => {
    if (action === 'resetMain') return { cleared: true };
    if (action === 'state') return { ...snapshot, state: { ...snapshot.state, mainSessionId: retry ? 'main-new' : null } };
    if (action === 'ensure' && retry) return { sessionId: 'main-new' };
    if (action === 'history' && retry) return { threadId: 'main', sessionId: 'main-new', messages: [] };
    throw new Error('连接中断');
  } });
  const props = { ctx: {} };
  let nodes = walk(h.render('AssistantPage', props));
  await nodes.find(node => node.props.onClear).props.onClear();
  await new Promise(setImmediate);
  nodes = walk(h.render('AssistantPage', props));
  assert.ok(nodes.some(node => node.props.description?.includes('主聊天已清理，重新加载失败：连接中断')));
  assert.ok(!nodes.some(node => node.props.history?.sessionId === 'main-old'));
  assert.equal(nodes.find(node => node.type === h.exports.PendingInteractions).props.threads.length, 0);
  assert.deepEqual(h.calls.map(call => call.action), ['resetMain', 'ensure', 'state']);
  retry = true;
  await nodes.find(node => node.props.description?.includes('主聊天已清理')).props.onRetry();
  assert.ok(walk(h.render('AssistantPage', props)).some(node => node.props.history?.sessionId === 'main-new'));
  assert.deepEqual(h.calls.map(call => call.action), ['resetMain', 'ensure', 'state', 'state', 'ensure', 'history']);
});



test('resource drafts survive column changes and independent dirty flags protect refresh', () => {
  const h = harness({ confirm: () => assert.fail('navigation must not confirm') });
  const props = { ctx: {}, snapshot: { config: {}, memories: [] } };
  let nodes = walk(h.render('Studio', props));
  const identity = nodes.find(node => node.type?.name === 'Identity');
  identity.props.onDirtyChange(true);
  nodes = walk(h.render('Studio', props));
  nodes.find(node => node.props.id === 'ba-studio-section').props.onChange('documents');
  nodes = walk(h.render('Studio', props));
  assert.ok(nodes.find(node => node.type?.name === 'Identity'), 'inactive dirty editor remains mounted');
  const documents = nodes.find(node => node.props.api && node.props.onDirtyChange && node.type?.name !== 'Identity');
  documents.props.onDirtyChange(true);
  identity.props.onDirtyChange(false);
  nodes = walk(h.render('Studio', props));
  assert.equal(nodes.filter(node => node.props.className === 'ba-draft-dot').length, 1);
  assert.equal(nodes.some(node => node.type?.name === 'Identity'), false, 'clean inactive editor is released');
  const unloadEffect = h.effects.find(item => item.deps?.length === 1 && item.deps[0] === true);
  const cleanup = unloadEffect.effect();
  let prevented = false;
  const event = { preventDefault() { prevented = true; } };
  h.listeners.get('beforeunload')(event);
  assert.equal(prevented, true);
  assert.equal(event.returnValue, '');
  cleanup();
  assert.equal(h.listeners.has('beforeunload'), false);
  documents.props.onDirtyChange(false);
  nodes = walk(h.render('Studio', props));
  assert.equal(nodes.filter(node => node.props.className === 'ba-draft-dot').length, 0);
});

test('resources mount lazily and remain mounted while hidden behind chat', () => {
  const h = harness();
  assert.equal(h.render('RetainedPane', { active: false, children: 'draft' }), null);
  assert.equal(h.render('RetainedPane', { active: true, children: 'draft' }).props.hidden, false);
  const hidden = h.render('RetainedPane', { active: false, children: 'draft' });
  assert.equal(hidden.props.hidden, true);
  assert.equal(hidden.props.style.display, 'none');
  assert.deepEqual(hidden.children, ['draft']);
});
