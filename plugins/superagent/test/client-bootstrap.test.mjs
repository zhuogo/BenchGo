import { retainAssistantSession } from '../client/session-retain.mjs';
import { createConfigSync } from '../client/config-sync.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { Context } from '@deepseek-ai/cordis';
import { webcrypto } from 'node:crypto';

const { transformSync } = createRequire(new URL('../../base/package.json', import.meta.url))('esbuild');
function load(path, overrides = {}, { suffix = '', globals = {} } = {}) {
  const module = { exports: {} };
  const empty = new Proxy({}, { get: () => () => {} });
  runInNewContext(transformSync(readFileSync(new URL(path, import.meta.url), 'utf8') + suffix, { loader: 'jsx', format: 'cjs' }).code, {
    module, exports: module.exports, AbortController, crypto: webcrypto, queueMicrotask: fn => fn(), setTimeout: fn => fn(),
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    document: { baseURI: 'https://benchgo.test/', dispatchEvent() {}, addEventListener() {}, removeEventListener() {}, createElement: () => ({ remove() {} }), head: { append() {} } },
    require: id => id.endsWith('session-retain.mjs') ? { retainAssistantSession } : overrides[id] || (id === 'react' ? { createElement: () => null } : empty),
    ...globals,
  });
  return module.exports;
}

test('declared client dependencies authorize native conversation and delivery services in optional child scope', async () => {
  const entry = load('../../base/client/index.jsx');
  const effects = [], errors = [], activated = [];
  const conversation = load('../client/conversation.jsx', { react: {
    createContext: () => ({}), createElement: () => null, useEffect: effect => effects.push(effect), useCallback: callback => callback, useMemo: read => read(),
    useLayoutEffect() {},
    useState: initial => [initial, value => { if (typeof value === 'string' && value) errors.push(value); }],
  } });
  const ctx = new Context();
  const sidebarRight = { openResource() {} };
  for (const name of entry.inject) ctx.provide(name, name === 'uiConversation' ? { binding: id => ({ activate: target => activated.push([id, target]) }) }
    : name === 'sessions' ? { retain: () => ({ ready: Promise.resolve(), release() {} }) } : name === 'sidebarRight' ? sidebarRight : {});
  let cleanup;
  const fiber = ctx.plugin({ inject: entry.inject, apply: parent => {
    parent.plugin({ apply: child => {
      assert.equal(child.sidebarRight, sidebarRight, 'local delivery inherits the declared native Sidebar service');
      conversation.AssistantConversation({ ctx: child, sessionId: 'main-session' });
      cleanup = effects[0]();
    } });
  } });
  try {
    await fiber;
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(errors, []);
    assert.deepEqual(activated, [['main-session', 'chat']]);
  } finally { cleanup?.(); await ctx.fiber.dispose(); }
});

test('opening artifacts and resolving reply files preserve shared state reads while mutations invalidate them', async () => {
  const calls = [], stateReads = [], module = load('../client/index.jsx', {
    '../../shared/client/perf-trace.mjs': { perfTrace: { time: () => () => {} } },
    '../../base/client/http-response.mjs': { readJsonResponse: response => response.json() },
    './config-sync.mjs': { assistantConfigSync: { begin: () => 0, accept: value => value } },
  }, { suffix: '\nexport { api };', globals: { URL, AbortSignal, fetch: async (_url, options) => {
    const { action } = JSON.parse(options.body); calls.push(action);
    if (action === 'state') return new Promise(resolve => stateReads.push(() => resolve({ json: async () => ({ config: {} }) })));
    return { json: async () => action === 'replyFileSource' ? { remote: false } : action === 'artifacts' ? { artifacts: [] } : { config: {} } };
  } } });
  const first = module.api('state');
  await module.api('replyFileSource', { threadId: 'main', sessionId: 'router', requestId: 'reply' });
  await module.api('artifacts');
  const joined = module.api('state');
  assert.deepEqual(calls, ['state', 'replyFileSource', 'artifacts']);
  stateReads.shift()(); await Promise.all([first, joined]);
  const beforeMutation = module.api('state');
  await module.api('config', {});
  const afterMutation = module.api('state');
  assert.deepEqual(calls.slice(-3), ['state', 'config', 'state']);
  stateReads.splice(0).forEach(release => release());
  await Promise.all([beforeMutation, afterMutation]);
});

test('assistant conversation retains the official composer without a replacement slot', () => {
  const source = readFileSync(new URL('../client/conversation.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /InboxComposer|mountComposerInboxAdapter|<textarea/);
  assert.match(source, /renderFactorySlot\('conversation\.content'/);
});

test('Router composer uses steering for every send gesture and preserves the official composer', () => {
  let options = { submitMode: 'steer' };
  const conversation = load('../../base/client/composer-notice.jsx', { react: {
    createContext: () => ({}), createElement: (component, props, ...children) => ({ component, props, children }),
    useContext: () => options, useMemo: read => read(), useCallback: callback => callback,
    useLayoutEffect() {}, useState: initial => [initial, () => {}],
  } });
  const OfficialComposer = () => {};
  const entry = { component: OfficialComposer, children: { 'conversation.input.attachments': {} } };
  const effects = [], entries = [];
  let changed;
  conversation.mountComposerNotice({
    effect: effect => effects.push(effect),
    slots: { entries: () => entries, subscribe: (_name, callback) => { changed = callback; return () => {}; } },
  });
  const dispose = effects[0]();
  entries.push(entry);
  changed();
  const calls = [];
  const keyboard = { submit: (...args) => calls.push(args) };
  const empty = select => select(undefined);
  const props = { keyboard, useBusyEnter: select => select('queue'), useSession: empty, useInput: empty, useNotices: empty };
  const renderComposer = () => entry.component(props).children[1];
  const router = renderComposer();
  assert.equal(router.component, OfficialComposer);
  assert.equal(router.props.useBusyEnter(value => value), 'steer');
  router.props.keyboard.submit('queue', 'enter');
  router.props.keyboard.submit('steer', 'click');
  assert.deepEqual(calls, [['steer', 'enter'], ['steer', 'click']]);
  options = {};
  assert.equal(renderComposer().props.keyboard, keyboard);
  options = null;
  assert.equal(renderComposer().props.useBusyEnter(value => value), 'queue');
  dispose();
  assert.equal(entry.component, OfficialComposer);
});

test('identity notification refreshes the sidebar snapshot even with a stale state read in flight', async () => {
  const sync = createConfigSync(), reads = [];
  let refreshIdentity;
  const assistant = load('../client/index.jsx', {
    './activity-remote.jsx': { mountAssistantActivity: (_ctx, _api, refresh) => { refreshIdentity = refresh; } },
    './config-sync.mjs': { assistantConfigSync: sync },
    '../../shared/client/perf-trace.mjs': { perfTrace: { time: () => () => {} } },
    '../../base/client/http-response.mjs': { readJsonResponse: response => response.json() },
  }, { suffix: '\nexport { api };', globals: { URL, AbortSignal, fetch: () => new Promise(resolve => {
    reads.push(name => resolve({ json: async () => ({ config: { revision: 1, name } }) }));
  }) } });
  assistant.mountAssistant({ effect: () => {}, slots: { inject: () => {} } });
  sync.accept({ revision: 1, name: '' }, sync.begin());
  const stale = assistant.api('state');
  const updated = new Promise(resolve => sync.subscribe(resolve));

  refreshIdentity();
  assert.equal(reads.length, 2);
  reads[1]('小北');
  await updated;
  reads[0]('');
  await stale;
  assert.equal(sync.getSnapshot().name, '小北');
});

test('first registered main panel opens SuperAgent and remount does not steal navigation', () => {
  const operations = [];
  const assistant = load('../client/index.jsx', { './execution-session-navigation.mjs': {
    executionSessionNavigation: { close: () => operations.push(['close-execution']) },
    registerExecutionSessionDiscovery() {},
  } });
  const ctx = {
    effect: effect => effect(),
    layout: { panelInfo: { getSnapshot: () => ({ activePanelId: 'other' }) }, selectPanel: id => operations.push(['select', id]) },
    slots: { inject: (_name, mount) => mount(), register: options => { operations.push(['register', options.key]); return () => {}; } },
  };
  assistant.mountAssistant(ctx);
  assert.deepEqual(operations, [['register', 'benchgo-assistant'], ['close-execution'], ['select', 'benchgo-assistant']]);
  operations.length = 0;
  assistant.mountAssistant(ctx);
  assert.deepEqual(operations, [['register', 'benchgo-assistant']]);
});
