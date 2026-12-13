import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { createModuleSource } from '../client/modules.mjs';
import * as helpers from '../client/sidebar-state.mjs';
import { sessionStatusSource } from '../client/session-status.mjs';
import * as resourceHelpers from '../../link/client/resource-state.mjs';
import { perfTrace } from '../../shared/client/perf-trace.mjs';
import * as destinations from '../client/workbench-destination.mjs';
const resourceNavigation={useResourceNavigation:()=>({scope:{mode:'current',deviceIds:[]},showLocal:true,remote:[],selected:[],devices:[],activeId:'local'}),remoteRecentRows:()=>[],installResourceReceiver:()=>()=>{}};

const require = createRequire(import.meta.url);
const { transformSync } = require('esbuild');
const source = readFileSync(new URL('../client/index.jsx', import.meta.url), 'utf8');
const code = transformSync(source + '\nexport { Projects, mountSidebarProjects }; export function setSidebarSnapshot(snapshot, defaultId) { data = snapshot; defaultWorkspaceId = defaultId; }', { loader: 'jsx', format: 'cjs' }).code;

function render(activeSessionId, options = {}) {
  const state = [], refs = [], effects = [], events = new Map(); let cursor = 0, refCursor = 0;
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(child => child !== false && child != null) }),
    useState: initial => { const index = cursor++; if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial; return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value; }]; },
    useRef: initial => refs[refCursor++] ||= { current: initial }, useEffect: effect => effects.push(effect),
    useMemo: calculate => calculate(),
    useId: () => 'sidebar-id',
    useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
  };
  const module = { exports: {} }, moduleSource = createModuleSource();
  moduleSource.update({base: true, harness: true, superagent: true, link: true, ...options.modules});
  const mocks = {
    '../../shared/client/ui/confirmation.jsx': { useConfirmation: () => [() => assert.fail('unexpected confirmation'), null] },
    '../../shared/client/segmented-control.jsx': { SegmentedControl: 'SegmentedControl' },
    '../../superagent/client/index.jsx': { AssistantSidebarEntry: 'AssistantSidebarEntry', PANEL: 'benchgo-assistant' },
    '../../shared/client/perf-trace.mjs': { perfTrace },
    './session-status.mjs': { sessionStatusSource },
    './workbench-destination.mjs': destinations,
    './workbench-sidebar.jsx': { WorkbenchRail: 'WorkbenchRail', WorkbenchSections: 'WorkbenchSections', SidebarSection: 'SidebarSection', matchesSidebarSearch: () => true },
  };
  runInNewContext(code, { module, exports: module.exports, crypto: globalThis.crypto, localStorage: { getItem: () => null }, document: { addEventListener: (name, handler) => events.set(name, handler), removeEventListener() {} }, window: { matchMedia: () => ({ matches: true }), __DSH_LINK_WORKBENCH__: options.linkWorkbench }, require: id => mocks[id] ?? (id.endsWith('resource-navigation.jsx') ? { ...resourceNavigation, ...(options.navigation ? { useResourceNavigation: () => options.navigation } : {}) } : id.endsWith('resource-navigation-store.mjs') ? { installResourceOpener: () => () => {} } : id.endsWith('resource-creation.jsx') ? { ResourceCreationDialog: 'ResourceCreationDialog' } : id.endsWith('resource-state.mjs') ? resourceHelpers : id.endsWith('modules.mjs') ? { moduleSource } : id === 'react' ? react : id.endsWith('sidebar-state.mjs') ? helpers : id.includes('superagent/client') ? { AssistantSidebarEntry: 'AssistantSidebarEntry' } : id.includes('device-launcher') ? { DeviceLauncher: 'DeviceLauncher' } : id.includes('device-switch') ? { DeviceSwitch: 'DeviceSwitch' } : {}) });
  const sessions = ['first', 'second', 'third'];
  module.exports.setSidebarSnapshot(options.commander ?? { loaded: true, projects: [{ id: 'recent', isDefault: true, sessionIds: sessions }], sessions: [] }, options.defaultId);
  const snapshot = options.sessionSnapshot ?? { ids: sessions, byId: Object.fromEntries(sessions.map(id => [id, { id, title: id, retainedBy: id === activeSessionId ? { mainView: 1 } : {}, blank: false, running: false }])) };
  const host = {
    layout: { panelInfo: { subscribe: () => () => {}, getSnapshot: () => ({ activePanelId: options.activePanelId ?? null }) } },
    sessions: { list: { getSnapshot: () => snapshot } },
    workspaces: { list: { getSnapshot: () => options.workspaces ?? ({ archivedSessionIds: [] }) } },
    remoteAccess: { source: () => ({ subscribe: () => () => {}, getSnapshot: () => true }) },
    uiSession: { sessionStatus: { getSnapshot: () => options.statuses ?? new Map() } },
    uiWorkspace: { openSession: id => options.onOpenSession?.(id) },
  };
  const renderSlot = (name, owner) => {
    assert.equal(name, 'benchgo.sidebar.session.row.trailing');
    options.onRenderSlot?.(name, owner);
    return options.taskSessionIds?.includes(owner.sessionId) ? react.createElement('span', { 'aria-label': '任务：真实任务' }, '任务') : null;
  };
  const props = { host, open() {}, newSession: options.newSession ?? (() => {}), wide: options.wide ?? true, expandSidebar() {}, renderSlot, panelNavigation: options.panelNavigation };
  let tree = module.exports.Projects(props);
  if (options.showArchived) {
    effects.forEach(effect => effect());
    events.get('commander:toggle-archive')();
    cursor = 0; refCursor = 0; tree = module.exports.Projects(props);
  }
  if (options.thenWide !== undefined) { cursor = 0; refCursor = 0; tree = module.exports.Projects({ ...props, wide: options.thenWide }); }
  const walk = node => {
    if (!node || typeof node !== 'object') return [];
    let resolved = node;
    while (resolved?.type?.name === 'ProjectHeader' || options.resolveIcons && ['SessionIcon', 'Activity', 'Icon'].includes(resolved?.type?.name)) resolved = resolved.type(resolved.props);
    return resolved ? [resolved, ...resolved.children.flatMap(walk), ...walk(resolved.props.action), ...walk(resolved.props.status)] : [];
  };
  const rerender = () => { cursor = 0; refCursor = 0; return walk(module.exports.Projects(props)); };
  options.onRerender?.(rerender);
  if (options.click) {
    const entry = walk(tree).find(node => node.props['aria-label'] === options.click);
    assert(entry, `Missing entry: ${options.click}`); entry.props.onClick();
    return rerender();
  }
  return walk(tree);
}

test('Recent and New Chat open a blank session directly for every display scope', () => {
  const local = { id: 'local', name: '本机' }, remote = { id: 'opaque:remote/id', name: '远端' };
  const base = { enabled: true, scope: { mode: 'all' }, showLocal: true, remote: [], selected: [local, remote], devices: [local, remote], activeId: local.id };
  for (const scope of ['all', 'current', 'selected']) {
    const navigation = { ...base, scope: { mode: scope }, selected: scope === 'selected' ? [remote] : base.selected };
    for (const entry of ['添加项目目录', '最近新聊天', '创建新聊天']) {
      const calls = [], nodes = render(undefined, { navigation, click: entry, wide: entry !== '创建新聊天', newSession: id => calls.push(id) });
      const dialogs = nodes.filter(node => node.type === 'ResourceCreationDialog');
      if (entry === '添加项目目录') {
        assert.equal(dialogs.length, 1);
        assert.equal(dialogs[0].props.navigation, navigation);
        assert.deepEqual(calls, []);
      } else {
        assert.equal(dialogs.length, 0, `${scope}: ${entry}`);
        assert.deepEqual(calls, [undefined]);
      }
    }
  }
  const calls = [];
  for (const entry of ['最近新聊天', '创建新聊天']) {
    const nodes = render(undefined, { navigation: { ...base, scope: { mode: 'current' }, devices: [local], selected: [local] }, click: entry, wide: entry !== '创建新聊天', newSession: id => calls.push(id) });
    assert.equal(nodes.some(node => node.type === 'ResourceCreationDialog'), false);
  }
  assert.equal(calls.length, 2, 'a single current device retains one-click creation');
});

test('remote creation dispatches the exact device and project without creating a local substitute', async () => {
  const local = { id: 'local', name: '本机' }, remote = { id: 'opaque:remote/id', name: '远端' }, calls = [], refreshed = [];
  const navigation = { enabled: true, scope: { mode: 'all' }, showLocal: true, remote: [], selected: [local, remote],
    devices: [local, remote], activeId: local.id, refreshProjects: device => refreshed.push(device) };
  let rerender;
  const nodes = render(undefined, { navigation, click: '添加项目目录', newSession: id => calls.push(id), onRerender: value => { rerender = value; } });
  const dialog = nodes.find(node => node.type === 'ResourceCreationDialog');
  await dialog.props.onSelected({ id: 'opaque:project/id' }, remote);
  const stage = rerender().find(node => node.props.target?.resource);
  assert.equal(stage.props.target.device, remote);
  assert.equal(stage.props.target.resource.resourceId, 'opaque:project/id');
  assert.equal(stage.props.target.resource.intent, 'newSession');
  assert.equal(rerender().some(node => node.type === 'ResourceCreationDialog'), false);
  assert.deepEqual(calls, []);
  assert.deepEqual(refreshed, [remote]);
});

test('collapsed sidebar removes the project and conversation content region', () => {
  const nodes = render(undefined, { wide: false });
  assert.equal(nodes.filter(node => node.props.className?.split(' ').includes('cmd-session')).length, 0);
  assert.equal(nodes.filter(node => node.props.className?.split(' ').includes('cmd-sidebar-content')).length, 0);
  assert(nodes.some(node => node.props['aria-label'] === '快捷工具栏'));
});

test('collapsing after use keeps the conversation list mounted but hidden, and expanding shows the same list', () => {
  const content = nodes => nodes.find(node => node.props.className?.split(' ').includes('cmd-sidebar-content'));
  const rows = nodes => nodes.filter(node => node.props.className?.split(' ').includes('cmd-session')).length;
  const collapsed = render(undefined, { thenWide: false });
  assert.equal(content(collapsed).props.hidden, true, 'the rail hides the list from layout, focus and assistive technology');
  assert.equal(rows(collapsed), 3, 'rows are retained, so expanding does not rebuild them');
  assert.equal(collapsed.find(node => node.type?.name === 'Menu' || node.props.listClassName === 'cmd-actions-popover')?.props.open ?? false, false);
  const expanded = render(undefined, { wide: false, thenWide: true });
  assert.equal(content(expanded).props.hidden, false);
  assert.equal(rows(expanded), 3);
  assert(readFileSync(new URL('../client/style.css', import.meta.url), 'utf8').includes('.cmd-sidebar-decks[hidden] { display: none; }'));
});

test('collaboration switches between mounted navigation lists while retaining the current workbench', () => {
  let rerender;
  const initial = render('first', { onRerender: renderCurrent => { rerender = renderCurrent; } });
  const tabs = nodes => nodes.find(node => node.type === 'SegmentedControl');
  const workbench = nodes => nodes.find(node => node.props.id === 'cmd-sidebar-workbench');
  const collaboration = nodes => nodes.find(node => node.props.id === 'cmd-sidebar-collaboration');
  const botList = nodes => nodes.find(node => node.type === 'AssistantSidebarEntry');
  assert.equal(tabs(initial).props.value, 'workbench');
  assert.equal(botList(initial).props.active, false);
  tabs(initial).props.onChange('collaboration');
  const switched = rerender();
  assert.equal(tabs(switched).props.value, 'collaboration');
  assert.equal(workbench(switched).props.inert, true);
  assert.equal(collaboration(switched).props.inert, false);
  assert.equal(botList(switched).props.active, true);
  assert(switched.some(node => node.props.className?.includes('is-selected')));
  tabs(switched).props.onChange('workbench');
  const restored = rerender();
  assert.equal(workbench(restored).props.inert, false);
  assert.equal(collaboration(restored).props.inert, true);
  assert(restored.some(node => node.props.className?.includes('is-selected')));
});

test('official panel navigation belongs to the workbench rail in both sidebar states', () => {
  const panelNavigation = { type: 'nav', props: { 'aria-label': '工具与自动化' }, children: [] };
  for (const wide of [true, false]) {
    const nodes = render(undefined, { wide, panelNavigation });
    const rail = nodes.findIndex(node => node.type === 'WorkbenchRail' && node.props.panelNavigation === panelNavigation);
    const conversations = nodes.findIndex(node => node.props.className?.split(' ').includes('cmd-sidebar-content'));
    assert(rail >= 0 && (conversations < 0 || conversations > rail));
  }
});

test('SuperAgent panel hides retained native session selection without deleting it', () => {
  const selected = nodes => nodes.filter(node => node.props.className?.split(' ').includes('is-selected'));
  assert(selected(render('first')).length > 0);
  assert.equal(selected(render('first', { activePanelId: 'benchgo-assistant' })).length, 0);
});

test('optional sidebar entries follow module availability while official chats remain usable', () => {
  const enabled = render('first');
  for (const type of ['AssistantSidebarEntry', 'DeviceLauncher', 'DeviceSwitch']) assert(enabled.some(node => node.type === type));
  const disabled = render('first', { modules: { superagent: false, link: false, harness: false } });
  for (const type of ['AssistantSidebarEntry', 'DeviceLauncher', 'DeviceSwitch']) assert(!disabled.some(node => node.type === type));
  assert(disabled.some(node => node.props.className?.split(' ').includes('cmd-session')));
  assert(disabled.some(node => node.type === 'SidebarSection' && node.props.section === 'recent'));
});

test('loaded sidebar has no selected row while no conversation is open', () => {
  const nodes = render(undefined);
  assert.equal(nodes.filter(node => node.props.className?.split(' ').includes('cmd-session')).length, 3);
  assert.equal(nodes.filter(node => node.props.className?.split(' ').includes('cmd-selected')).length, 0);
  assert.equal(nodes.filter(node => node.props['aria-current'] === 'page').length, 0);
  assert.equal(nodes.filter(node => node.props.className?.split(' ').includes('is-selected')).length, 0);
});

test('restoring and switching current conversation selects exactly one matching row', () => {
  for (const active of ['first', 'second', 'third']) {
    const nodes = render(active), selected = nodes.filter(node => node.props['aria-current'] === 'page');
    assert.equal(selected.length, 1);
    assert(selected[0].children.some(child => child.type === 'span' && child.children.includes(active)));
    assert.equal(nodes.filter(node => node.props.className?.split(' ').includes('cmd-selected')).length, 1);
    assert.equal(nodes.filter(node => node.props.className?.split(' ').includes('is-selected')).length, 1);
  }
});

test('official conversation rows navigate to their own Harness session after selection', () => {
  const opened = [];
  const nodes = render('first', { onOpenSession: id => opened.push(id) });
  const rows = nodes.filter(node => node.props.className?.split(' ').includes('cmd-session'));
  rows[1].props.onClick();
  rows[2].props.onClick();
  assert.deepEqual(opened, ['second', 'third']);
  const selected = render(opened.at(-1)).filter(node => node.props['aria-current'] === 'page');
  assert.equal(selected.length, 1);
  assert(selected[0].children.some(node => node.type === 'span' && node.children.includes('third')));
});

test('official workspaces render projects and conversations before Commander state returns', () => {
  const calls=[],nodes=render('first',{
    modules:{superagent:false},
    commander:{loaded:false,projects:[],sessions:[]},defaultId:'recent',
    workspaces:{phase:'ready',archivedSessionIds:[],items:[{workspaceId:'recent',title:'default',sessionIds:['first','second']},{workspaceId:'fresh',title:'Fresh project',sessionIds:['third']}]},
    newSession:id=>calls.push(id),
  });
  assert(nodes.some(node=>node.type==='span'&&node.children.includes('Fresh project')));
  assert.equal(nodes.filter(node=>node.props.className?.split(' ').includes('cmd-session')).length,2);
  assert.equal(nodes.filter(node=>node.props['aria-current']==='page').length,1);
  assert.equal(nodes.some(node=>node.children.includes('正在读取项目…')),false);
  nodes.find(node=>node.props['aria-label']==='在 Fresh project 新聊天').props.onClick();
  assert.deepEqual(calls,['fresh']);
});

test('Recent and project new-chat buttons create independent conversations without touching voice history', async () => {
  const requests=[],opened=[],old={id:'voice-old',blank:true,title:'语音历史',events:[{type:'plugin:benchgo-plugin/voice-conversation',data:{kind:'call-start',callId:'old-call'}}]},projects=[{id:'recent',isDefault:true},{id:'fresh',title:'Fresh project'}];
  const host={workspaces:{},sessions:{create:async request=>{requests.push(request);return 'new-'+requests.length;}},uiWorkspace:{startSession:()=>assert.fail('must not reuse blank session'),openSession:id=>opened.push(id)}};
  const actions=[];
  const nodes=render('voice-old',{
    commander:{loaded:true,projects,sessions:[]},defaultId:'recent',
    workspaces:{phase:'ready',archivedSessionIds:[],items:[{workspaceId:'recent',sessionIds:[old.id]},{workspaceId:'fresh',title:'Fresh project',sessionIds:[]}]},
    sessionSnapshot:{ids:[old.id],byId:{[old.id]:old}},
    newSession:projectId=>actions.push(helpers.startSidebarSession(host,projects,projectId,'recent',async()=>({workspaceId:'recent'}))),
  });
  for(const label of ['最近新聊天','在 Fresh project 新聊天']){
    nodes.find(node=>node.props['aria-label']===label).props.onClick({stopPropagation(){}});
    await actions.at(-1);
  }
  assert.deepEqual(requests,[{workspaceId:'recent'},{workspaceId:'fresh'}]);
  assert.deepEqual(opened,['new-1','new-2']);
  assert.equal(old.events[0].data.callId,'old-call');
});

test('ready empty official workspaces clear stale projects and rows', () => {
  const nodes=render(undefined,{workspaces:{phase:'ready',items:[],archivedSessionIds:[]},sessionSnapshot:{ids:[],byId:{}}});
  assert.equal(nodes.filter(node=>node.props.className?.split(' ').includes('cmd-session')).length,0);
  assert.equal(nodes.some(node=>node.children.includes('暂无项目')),true);
});

const sessionRows = nodes => nodes.filter(node => node.props.className?.split(' ').includes('cmd-session'));
const rowTitles = nodes => sessionRows(nodes).map(row => row.children.find(child => child.type === 'span')?.children[0]);

test('sidebar hides official subagents while preserving Workers and ordinary branches in every list', () => {
  const ids = ['main', 'side', 'old-side', 'worker', 'child-worker', 'im', 'ordinary', 'subagent', 'nested-subagent', 'voice-subagent', 'branch'];
  const options = {
    commander: { loaded: true, sessions: [], privateSessionIds: ['main', 'side', 'old-side', 'im'] },
    workspaces: { phase: 'ready', items: [], archivedSessionIds: [] },
    sessionSnapshot: { ids, byId: Object.fromEntries(ids.map(id => [id, { id, title: id, blank: id === 'voice-subagent',
      ...id.includes('subagent') ? { origin: 'subagent', parentId: id === 'nested-subagent' ? 'subagent' : 'ordinary' } : {},
      ...id === 'branch' ? { parentId: 'ordinary' } : {},
      projectionValues: id === 'im' ? { benchgoChannelSource: { channel: 'feishu' } } : id === 'voice-subagent' ? { benchgoVoice: { used: true } } : {} }])) },
  };
  const expected = ['worker', 'child-worker', 'ordinary', 'branch'];
  assert.deepEqual(rowTitles(render('subagent', options)), expected);
  options.workspaces.items = [{ workspaceId: 'recent', sessionIds: ids }];
  options.defaultId = 'recent';
  assert.deepEqual(rowTitles(render(undefined, options)), expected);
  options.workspaces.archivedSessionIds = ids;
  assert.deepEqual(rowTitles(render(undefined, { ...options, showArchived: true })), expected);
  options.workspaces.items = [{ workspaceId: 'project', title: 'Project', sessionIds: ids }];
  assert.deepEqual(rowTitles(render(undefined, { ...options, showArchived: true })), expected);
});

test('native fallback cannot expose an official subagent through its owner identity', () => {
  for (const archived of [false, true]) {
    const sessions = [
      { id: 'child-native', title: 'Hidden child', ownerSessionId: 'subagent', parentId: 'native-parent', projectId: 'recent', archived },
      { id: 'ordinary-native', title: 'Visible delegate', ownerSessionId: 'ordinary', parentId: 'native-parent', projectId: 'recent', archived },
    ];
    const nodes = render(undefined, {
      showArchived: archived,
      commander: { loaded: true, projects: [], sessions },
      defaultId: 'recent',
      workspaces: { phase: 'ready', items: [{ workspaceId: 'recent', sessionIds: ['subagent', 'ordinary'] }], archivedSessionIds: archived ? ['subagent', 'ordinary'] : [] },
      sessionSnapshot: { ids: ['subagent', 'ordinary'], byId: {
        subagent: { id: 'subagent', title: 'Subagent', blank: false, origin: 'subagent' },
        ordinary: { id: 'ordinary', title: 'Ordinary', blank: false },
      } },
    });
    assert.deepEqual(rowTitles(nodes), ['Visible delegate', 'Ordinary']);
  }
});

test('ownership pending rows remain hidden until the current catalog identity was checked', () => {
  const options = { commander: { loaded: false, sessions: [] } };
  assert.deepEqual(rowTitles(render(undefined, options)), []);
  options.commander = { loaded: true, sessions: [], ownershipVerifiedIds: ['first', 'second'], privateSessionIds: ['second'] };
  assert.deepEqual(rowTitles(render(undefined, options)), ['first']);
  options.commander.ownershipVerifiedIds.push('third');
  assert.deepEqual(rowTitles(render(undefined, options)), ['first', 'third']);
});

test('official ungrouped sessions join Recent without attaching a Workspace or duplicating its members', () => {
  const opened = [], nodes = render('second', {
    defaultId: 'recent', onOpenSession: id => opened.push(id),
    workspaces: { phase: 'ready', items: [{ workspaceId: 'recent', sessionIds: ['first'] }, { workspaceId: 'project', title: 'Project', sessionIds: ['third'] }], archivedSessionIds: [] },
  });
  assert.deepEqual(rowTitles(nodes), ['first', 'second']);
  const second = sessionRows(nodes).find(row => row.children.some(child => child.children?.includes('second')));
  assert.equal(second.props['aria-current'], 'page'); second.props.onClick();
  assert.deepEqual(opened, ['second']);
});

test('Link shows a Worker under its project when the workspace stream lags the host read', () => {
  const earlier = '2026-11-23T03:14:00.000Z', later = '2026-11-23T03:14:20.000Z';
  const project = { id: 'fde', title: 'FDE', path: '/fde', sessionIds: ['worker'], updatedAt: later };
  const streamProject = { workspaceId: project.id, title: project.title, path: project.path, sessionIds: [], updatedAt: earlier };
  const workspaces = { phase: 'ready', items: [streamProject] };
  const worker = { id: 'worker', title: '勘察FDE与CLI', blank: false, retainedBy: {} };
  let rerender;
  const nodes = render('worker', {
    linkWorkbench: true, workspaces, commander: { loaded: true, projects: [project], sessions: [] },
    sessionSnapshot: { ids: ['worker'], byId: { worker } }, onRerender: update => { rerender = update; },
  });
  assert.deepEqual(rowTitles(nodes), [], 'the Worker is absent from Recent');
  nodes.find(node => node.type === 'button' && node.children.some(child => child.children?.includes('FDE'))).props.onClick();
  assert.deepEqual(rowTitles(rerender()), [worker.title], 'the Worker appears once under the expanded project');

  workspaces.items = [{ ...streamProject, updatedAt: '2026-11-23T03:15:00.000Z' }];
  assert.deepEqual(rerender().find(node => node.props.className === 'cmd-project-children').children.map(node => node.props.className), ['cmd-sidebar-empty'], 'an older read cannot override a later workspace membership');
  workspaces.items = [];
  assert.equal(rerender().some(node => node.children.includes('FDE')), false, 'an older read cannot restore a deleted project');
});

test('Recent keeps ungrouped sessions when the ready official Workspace catalog is empty', () => {
  const nodes = render(undefined, { workspaces: { phase: 'ready', items: [], archivedSessionIds: [] } });
  assert.deepEqual(rowTitles(nodes), ['first', 'second', 'third']);
});

test('ungrouped discovery follows list.ids and excludes missing, blank and dismissed catalog rows', () => {
  const records = ['worker', 'blank', 'dismissed', 'not-listed'].map(id => [id, { id, title: id, blank: id === 'blank', retainedBy: {} }]);
  const nodes = render(undefined, {
    commander: { loaded: true, sessions: [], projects: [], deletedHarnessIds: ['dismissed'] },
    workspaces: { phase: 'ready', items: [], archivedSessionIds: [] },
    sessionSnapshot: { ids: ['worker', 'missing', 'blank', 'dismissed'], byId: Object.fromEntries(records) },
  });
  assert.deepEqual(rowTitles(nodes), ['worker']);
});

test('durable voice activity keeps blank official sessions visible, selectable and archivable without showing unused blanks', () => {
  const records=[['call-start',30],['legacy-voice',20],['ungrouped-voice',10]].map(([id,updatedAt])=>[id,{id,blank:true,displayTitle:'default-workspace',updatedAt,retainedBy:id==='legacy-voice'?{mainView:1}:{},projectionValues:{benchgoVoice:{used:true,startedAt:updatedAt,lastActivityAt:updatedAt}}}]);
  const options={defaultId:'recent',commander:{loaded:true,projects:[],sessions:[]},workspaces:{phase:'ready',items:[{workspaceId:'recent',sessionIds:['call-start','legacy-voice','unused']}],archivedSessionIds:[]},sessionSnapshot:{ids:[...records.map(([id])=>id),'unused'],byId:{...Object.fromEntries(records),unused:{id:'unused',blank:true,projectionValues:{benchgoVoice:null}}}}};
  const nodes=render('legacy-voice',options),rows=sessionRows(nodes);
  assert.equal(rows.length,3);assert.deepEqual(rowTitles(nodes),['语音对话','语音对话','语音对话']);
  assert.equal(rows.filter(node=>node.props['aria-current']==='page').length,1);
  assert.equal(nodes.filter(node=>node.props['aria-label']==='归档对话').length,3);
  assert.equal(sessionRows(render(undefined,{...options,showArchived:true,workspaces:{...options.workspaces,archivedSessionIds:['legacy-voice']}})).length,1);
  assert.equal(sessionRows(render(undefined,{...options,commander:{...options.commander,deletedHarnessIds:['call-start']}})).length,2);
});

test('ungrouped and default Workspace rows share official pin and recent activity ordering', () => {
  const nodes = render(undefined, {
    defaultId: 'recent', workspaces: { phase: 'ready', items: [{ workspaceId: 'recent', sessionIds: ['default'] }, { workspaceId: 'project', sessionIds: ['project'] }], archivedSessionIds: [], pinnedSessionIds: ['pinned'] },
    sessionSnapshot: { ids: ['old', 'default', 'pinned', 'new', 'project'], byId: Object.fromEntries([
      ['old', 10], ['default', 30], ['pinned', 1], ['new', '2026-11-08T00:00:00Z'], ['project', 100],
    ].map(([id, updatedAt]) => [id, { id, title: id, updatedAt, blank: false, retainedBy: {} }])) },
  });
  assert.deepEqual(rowTitles(nodes), ['pinned', 'new', 'default', 'old']);
});

test('recent voice activity sorts beside text prompts and preserves pin priority', () => {
  const records=[{id:'voice',title:'Voice',blank:true,updatedAt:1,projectionValues:{benchgoVoice:{used:true,lastActivityAt:50}}},{id:'text',title:'Text',blank:false,updatedAt:30},{id:'pinned',title:'Pinned',blank:false,updatedAt:2}];
  const nodes=render(undefined,{defaultId:'recent',workspaces:{phase:'ready',items:[{workspaceId:'recent',sessionIds:records.map(row=>row.id)}],archivedSessionIds:[],pinnedSessionIds:['pinned']},sessionSnapshot:{ids:records.map(row=>row.id),byId:Object.fromEntries(records.map(row=>[row.id,row]))}});
  assert.deepEqual(rowTitles(nodes),['Pinned','Voice','Text']);
});

test('ungrouped rows follow the official archive set and retain their own navigation identity after restore', () => {
  const base = { defaultId: 'recent', workspaces: { phase: 'ready', items: [{ workspaceId: 'recent', sessionIds: ['first'] }], archivedSessionIds: ['second'] } };
  assert.deepEqual(rowTitles(render(undefined, base)), ['first', 'third']);
  const archived = render(undefined, { ...base, showArchived: true });
  assert.deepEqual(rowTitles(archived), ['second']);
  assert(archived.some(node => node.props['aria-label'] === '取消归档对话'));
  assert.deepEqual(rowTitles(render('second', { ...base, workspaces: { ...base.workspaces, archivedSessionIds: [] } })), ['first', 'second', 'third']);
});

test('an archived project never captures ungrouped rows through two absent cwd fields', () => {
  const nodes = render(undefined, { showArchived: true, defaultId: 'recent',
    workspaces: { phase: 'ready', items: [{ workspaceId: 'recent', sessionIds: ['first'] }, { workspaceId: 'project', title: 'Project', sessionIds: ['third'] }], archivedSessionIds: ['second', 'third'] },
  });
  assert.deepEqual(rowTitles(nodes), ['third', 'second']);
});

test('custom sidebar renders its own trailing slot for default and ungrouped sessions', () => {
  const calls = [], nodes = render(undefined, { taskSessionIds: ['second'], onRenderSlot: (name, owner) => calls.push([name, owner.sessionId]),
    defaultId: 'recent', workspaces: { phase: 'ready', items: [{ workspaceId: 'recent', sessionIds: ['first'] }], archivedSessionIds: [] },
  });
  assert.deepEqual(calls, ['first', 'second', 'third'].map(id => ['benchgo.sidebar.session.row.trailing', id]));
  assert.equal(nodes.filter(node => node.props['aria-label'] === '任务：真实任务').length, 1);
});

test('custom sidebar registers its own extension ownership without reading or replacing official components', () => {
  const module = { exports: {} };
  runInNewContext(code, { module, exports: module.exports, require: id => id === 'react' ? { createElement: (type, props) => ({ type, props }) } : {} });
  const open = () => {}, newSession = () => {}, ensureRecent = () => {};
  let registration, component, removed = false;
  const host = { slots: {
    entries: () => assert.fail('must not inspect or mutate official components'),
    inject: (name, setup) => { assert.equal(name, 'sidebar.workspaces'); return setup(); },
    register: (options, view) => { registration = options; component = view; return () => { removed = true; }; },
  } };
  const dispose = module.exports.mountSidebarProjects(host, open, newSession, ensureRecent);
  assert.equal(component, module.exports.Projects); assert.equal(registration.priority, -10);
  assert.deepEqual(Object.keys(registration.children), ['benchgo.sidebar.session.row.trailing']);
  assert.deepEqual({ ...registration.children['benchgo.sidebar.session.row.trailing'] }, { kind: 'list', scope: 'root', inline: true });
  const injected = registration.inject();
  assert.equal(injected.host, host); assert.equal(injected.open, open); assert.equal(injected.newSession, newSession);
  assert.equal(injected.ensureRecent, ensureRecent);
  dispose(); assert.equal(removed, true);
});

test('live official sessions light their workspace without adding a global toolbar indicator', () => {
  for (const [status, expected] of [[{}, undefined], [{ running: true }, 'running'], [{ running: true, pendingInteraction: true }, 'waiting']]) {
    const nodes = render(undefined, {
      defaultId: 'recent', statuses: new Map([['third', status]]),
      workspaces: { phase: 'ready', items: [{ workspaceId: 'recent', sessionIds: ['first', 'second'] }, { workspaceId: 'project', title: 'Project', sessionIds: ['third'] }] },
    });
    const activity = nodes.filter(node => node.props.className === 'cmd-project-activity');
    assert.equal(activity.length, expected ? 1 : 0);
    assert.equal(activity[0]?.props.status, expected);
    const toolbar = nodes.find(node => node.props['aria-label'] === '快捷工具栏');
    assert.equal(toolbar.children.some(node => node.props?.status !== undefined), false, 'workspace activity never reaches the toolbar');
  }
});

test('Recent shows activity for its default workspace', () => {
  const nodes = render(undefined, { statuses: new Map([['first', { pendingInteraction: true }]]) });
  const recent = nodes.find(node => node.type === 'SidebarSection' && node.props.section === 'recent');
  assert.equal(recent.props.status.props.status, 'waiting');
});

test('session list exposes unread completed, running and waiting icons without keeping workspace activity lit after completion', () => {
  const nodes=render(undefined,{statuses:new Map([['first',{running:false,completionUnread:true}],['second',{running:true}],['third',{running:true,pendingInteraction:{kind:'question'}}]])});
  const rows=nodes.filter(node=>node.props.className?.split(' ').includes('cmd-session'));
  assert.deepEqual(rows.map(row=>row.children.find(child=>typeof child==='object')?.props.status),['completed','running','waiting']);
  const completed=render(undefined);
  assert.equal(completed.some(node=>node.props.className==='cmd-project-activity'),false);
  assert.equal(Boolean(completed.find(node=>node.type==='SidebarSection' && node.props.section==='recent').props.status),false);
});

test('reading a completed session restores its original tool icon', () => {
  const unread = render(undefined, { resolveIcons: true, statuses: new Map([['first', { running: false, completionUnread: true }]]) });
  assert.equal(unread.filter(node => node.props.className?.includes('cmd-status-completed')).length, 1);
  assert.equal(unread.filter(node => node.props.className === 'cmd-icon cmd-deepseek').length, 2);
  // The official main view acknowledges completionUnread when the user opens the session.
  const read = render('first', { resolveIcons: true, statuses: new Map([['first', { running: false, completionUnread: false }]]) });
  assert.equal(read.filter(node => node.props.className?.includes('cmd-status-completed')).length, 0);
  assert.equal(read.filter(node => node.props.className === 'cmd-icon cmd-deepseek').length, 3);
  const restored = render(undefined, { resolveIcons: true });
  assert.equal(restored.filter(node => node.props.className?.includes('cmd-status-completed')).length, 0, 'historical stopped sessions are not automatically unread');
  assert.equal(restored.filter(node => node.props.className === 'cmd-icon cmd-deepseek').length, 3);
});

test('read coding agent sessions restore their provider icon too', () => {
  const commander = { loaded: true, projects: [{ id: 'recent', isDefault: true, sessionIds: ['first'] }], sessions: [{ id: 'native-first', ownerSessionId: 'first', projectId: 'recent', provider: 'codex', status: 'idle', turnId: 'finished' }] };
  const unread = render(undefined, { commander, resolveIcons: true, statuses: new Map([['first', { completionUnread: true }]]) });
  assert.equal(unread.filter(node => node.props.className?.includes('cmd-status-completed')).length, 1);
  const read = render('first', { commander, resolveIcons: true, statuses: new Map([['first', { completionUnread: false }]]) });
  assert.equal(read.filter(node => node.props.className?.includes('cmd-status-completed')).length, 0);
  assert.equal(read.filter(node => node.props.className === 'cmd-icon cmd-codex').length, 1);
});

test('archived and dismissed official sessions do not keep workspace activity visible', () => {
  for (const archived of [true, false]) {
    const nodes = render(undefined, {
      defaultId: 'recent', statuses: new Map([['third', { running: true }]]),
      commander: { loaded: true, sessions: [], projects: [], deletedHarnessIds: archived ? [] : ['third'] },
      workspaces: { phase: 'ready', archivedSessionIds: archived ? ['third'] : [], items: [{ workspaceId: 'project', sessionIds: ['third'] }] },
    });
    assert.equal(nodes.some(node => node.props.className === 'cmd-project-activity'), false);
  }
});

test('archived project and recent sessions expose only unarchive and delete buttons', () => {
  const nodes = render(undefined, { showArchived: true,
    commander: { loaded: true, projects: [], sessions: [{ id: 'native', title: 'Native', provider: 'codex', archived: true, status: 'disconnected', projectId: 'project' }] },
    workspaces: { phase: 'ready', archivedSessionIds: ['first', 'second'], pinnedSessionIds: ['first'], items: [{ workspaceId: 'project', path: '/project', title: 'Project', sessionIds: ['first'] }, { workspaceId: 'recent', path: '/recent', title: 'Recent', isDefault: true, sessionIds: ['second'] }] },
  });
  const rows = nodes.filter(node => node.props.className?.split(' ').includes('cmd-session-row'));
  assert.equal(rows.length, 3);
  const walk = node => node && typeof node === 'object' ? [node, ...node.children.flatMap(walk)] : [];
  for (const row of rows) {
    assert(row.props.className.includes('is-archived'));
    const children = walk(row), actions = children.filter(node => node.type === 'button' && node.props.className?.includes('cmd-session-quick'));
    assert.deepEqual(actions.map(node => node.props['aria-label']), ['取消归档对话', '删除对话']);
    assert(children.some(node => node.props.name === 'unarchive'));
    assert(!children.some(node => node.props.className === 'cmd-session-more'));
  }
});
