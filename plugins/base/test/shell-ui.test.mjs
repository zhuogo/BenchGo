import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {transform} from 'esbuild';
import {SlotCore} from '../../../deepseek-harness/packages/client/ui-slots/src/client/index.ts';
import {shellUi} from '../scripts/shell-ui.mjs';
import {createResponsiveLayoutActions} from '../client/responsive-layout.mjs';
import * as settingsShell from '../client/settings-shell.mjs';
import {sessionStatusSource} from '../client/session-status.mjs';

test('session status reads the new Cordis service or the legacy owned field', () => {
  const status = { getSnapshot: () => new Map(), subscribe: () => () => {} };
  const session = Object.create({ get sessionStatus() { throw Error('without inject'); } });
  assert.equal(sessionStatusSource({ get: name => name === 'uiSession.sessionStatus' && status, uiSession: session }), status);
  assert.equal(sessionStatusSource({ uiSession: { sessionStatus: status } }), status);
  assert.equal(sessionStatusSource({ uiSession: session }), undefined);
});
const handlers=[];shellUi().setup({onLoad:(meta,callback)=>handlers.push({...meta,callback})});
test('viewport commits at both shell breakpoints and coalesces continuous resizing',()=>{
  const commits=[], scheduled=new Map();let next=0;
  const actions=createResponsiveLayoutActions({setViewportWidth:width=>commits.push(width)},(fn,delay)=>{const id=++next;scheduled.set(id,{fn,delay});return id},id=>scheduled.delete(id));
  actions.setViewportWidth(800);assert.deepEqual(commits,[800]);
  actions.setViewportWidth(760);actions.setViewportWidth(540);assert.deepEqual(commits,[800,760]);
  actions.setViewportWidth(1030);assert.deepEqual(commits,[800,760,1030]);
  actions.setViewportWidth(1100);actions.setViewportWidth(1180);assert.deepEqual(commits,[800,760,1030]);
  assert.equal(scheduled.size,1);assert.equal([...scheduled.values()][0].delay,90);
  [...scheduled.values()][0].fn();assert.deepEqual(commits,[800,760,1030,1180]);
  actions.setViewportWidth(760);assert.deepEqual(commits,[800,760,1030,1180,760]);
  actions.dispose();
});
test('narrow viewport changes settle to their actual width and returning cancels stale work',()=>{
  const commits=[],scheduled=new Map();let next=0;
  const actions=createResponsiveLayoutActions({setViewportWidth:width=>commits.push(width)},fn=>{const id=++next;scheduled.set(id,fn);return id},id=>scheduled.delete(id));
  actions.setViewportWidth(740);actions.setViewportWidth(710);actions.setViewportWidth(700);
  assert.deepEqual(commits,[740]);assert.equal(scheduled.size,1);
  const [id,commit]=[...scheduled][0];scheduled.delete(id);commit();assert.deepEqual(commits,[740,700]);
  actions.setViewportWidth(720);actions.setViewportWidth(700);assert.equal(scheduled.size,0);
  actions.setViewportWidth(800);assert.deepEqual(commits,[740,700,800]);
  actions.setViewportWidth(810);actions.dispose();assert.deepEqual(commits,[740,700,800,810]);
});
for(const [pkg,file]of [['ui-settings-general','SettingsRoot.tsx'],['ui-sidebar','SidebarRoot.tsx'],['ui-layout','AppFrame.tsx']])test('build-only '+file+' adapter compiles without modifying upstream',async()=>{const path=fileURLToPath(new URL('../../../deepseek-harness/packages/client/'+pkg+'/src/client/'+file,import.meta.url)),before=await readFile(path,'utf8'),handler=handlers.find(h=>h.filter.test(path)),result=await handler.callback({path});assert.equal(result.loader,'tsx');await transform(result.contents,{loader:'tsx'});assert.equal(await readFile(path,'utf8'),before);if(file==='SettingsRoot.tsx'){assert.match(result.contents,/return page \? content : <div className=\{css.overlay\}/);assert.match(result.contents,/page && "cmd-settings-page"/);assert.match(result.contents,/id === "harness-tools"/);assert.match(result.contents,/id === "media"/);}if(file==='SidebarRoot.tsx'){assert.match(result.contents,/const wide = drawer \|\| !collapsed/);assert.doesNotMatch(result.contents,/css\.railIn,/);}});
test('locale adapter preserves existing bound translators and forwards all other keys',async()=>{
  const {transformSync}=await import('esbuild'),{runInNewContext}=await import('node:vm');const source=await readFile(new URL('../client/shell-ui.jsx',import.meta.url),'utf8');const code=transformSync(source,{loader:'jsx',format:'cjs'}).code,module={exports:{}};runInNewContext(code,{module,exports:module.exports,require:()=>({}),Error});const locale={getLocale:()=>({active:'zh'}),translate:(ns,key)=>ns+':'+key},oldBound=key=>locale.translate('workspace',key);locale.translate=module.exports.recentTranslation(locale,locale.translate);assert.equal(oldBound('workspace.defaultName'),'最近');assert.equal(oldBound('other'),'workspace:other');
});

test('the Windows caption keeps the official accessible toggle outside the inert local shell', async () => {
  const path=fileURLToPath(new URL('../../../deepseek-harness/packages/client/ui-sidebar/src/client/SidebarRoot.tsx',import.meta.url));
  const result=await handlers.find(handler=>handler.filter.test(path)).callback({path});
  assert.match(result.contents,/windowsTitlebar \? createPortal\(toggle, document\.body\) : toggle/);
  assert.match(result.contents,/new Event\('benchgo:sidebar-toggle', \{ cancelable: true \}\)/);
  assert.match(result.contents,/captionCollapsed \?\? collapsed/);
  assert.match(result.contents,/aria-label=\{toggleLabel\}/);
  assert.match(result.contents,/aria-keyshortcuts=\{shortcut\?\.aria\}/);
});
test('stock Desktop retains update controls and other shells only show connection recovery',async()=>{
  const path=fileURLToPath(new URL('../../../deepseek-harness/packages/client/ui-settings-general/src/client/SettingsRoot.tsx',import.meta.url));
  const result=await handlers.find(handler=>handler.filter.test(path)).callback({path});
  assert.match(result.contents,/clsx\(css.triggerRow, !wide && css.railRow, 'cmd-sidebar-footer'\)/);
  assert.match(result.contents,/<div className="cmd-sidebar-status">\s*\{stockDesktop && desktopUpdate \? <>[\s\S]*?<DesktopUpdateIndicator[\s\S]*?onOpen=\{openDesktopUpdate\} \/>[\s\S]*?<\/> : \(\s*<ConnectionIndicator[\s\S]*?onReconnect=\{reconnect\}\s*\/>\s*\)\}\s*<\/div>/);
  assert.match(result.contents,/state=\{wide \? connectionIndicator : undefined\}/);
  assert.match(result.contents,/typeof globalThis.dshDesktop.updates\?\.apply !== "function"/);
  assert.match(result.contents,/desktopUpdate\.presentation\?\.phase !== 'installing'/);
  const css=await readFile(new URL('../client/style.css',import.meta.url),'utf8');
  assert(result.contents.indexOf('className="cmd-sidebar-status"') < result.contents.indexOf("{renderSlot('settings.launcher'"), 'keyboard order follows visual order');
  assert.match(css,/\.cmd-sidebar-status:empty\s*\{ display: none/);
  assert.match(css,/\.cmd-shell-sidebar:has\(\.cmd-projects\) \[class\*="_regionArea"\]\s*\{ flex: 1; min-height: 0;/);
  assert.match(css,/\.cmd-workbench-sidebar\.cmd-narrow \.cmd-sidebar-nav\s*\{[^}]*position: static;/);
  assert.match(css,/\.cmd-shell-sidebar \.cmd-sidebar-panels\s*\{[^}]*flex-direction: column;[^}]*align-items: center;/);
  assert.match(css,/\.cmd-workbench-rail \.cmd-sidebar-panels\s*\{[^}]*display: grid;/);
});
test('automatic onboarding waits for settings to close while explicit onboarding remains available', async () => {
  const { runInNewContext } = await import('node:vm');
  const path = fileURLToPath(new URL('../../../deepseek-harness/packages/client/ui-settings-general/src/client/SettingsRoot.tsx', import.meta.url));
  const { contents } = await handlers.find(handler => handler.filter.test(path)).callback({ path });
  const selection = contents.match(/  const onboardingStep = [\s\S]*?\n\n/u)?.[0];
  assert(selection);
  const onboardingSteps = [{ id: 'welcome' }];
  const context = { onboardingSteps, onboardingActive: true, completedOnboarding: new Set() };
  const select = (open, requestedOnboarding) => runInNewContext(`${selection}\nonboardingStep`, { ...context, open, requestedOnboarding });
  assert.equal(select(true, undefined), undefined);
  assert.equal(select(false, undefined), onboardingSteps[0]);
  assert.equal(select(true, 'welcome'), onboardingSteps[0]);
  assert.doesNotMatch(contents, /if \(appeared && open\) close\(\)/);
});
test('the settings shell and native badge adapt to both Host layouts and late registrations',async()=>{
  const {transformSync}=await import('esbuild'),{runInNewContext}=await import('node:vm');
  const source=await readFile(new URL('../client/shell-ui.jsx',import.meta.url),'utf8'),module={exports:{}};
  function SettingsRoot() {}
  const react = { createElement: (type, props) => ({ type, props }) };
  runInNewContext(transformSync(source,{loader:'jsx',format:'cjs'}).code,{module,exports:module.exports,Error,require:id=>id==='react'?react:id==='./tools-page.jsx'?{mountToolsPage(){}}:id==='./settings-shell.mjs'?settingsShell:{AppFrame(){},SidebarRoot(){},SettingsRoot}});
  const native=()=> '重试更新',other=()=> '其它提示',cleanups=[];
  const core=new SlotCore();
  const single={kind:'single',scope:'root'};
  core.register({name:'root',children:{sidebar:single}},()=>null);
  core.register({name:'sidebar',children:{'sidebar.toggle.badge':single,'sidebar.settings':single,'sidebar.workspaces':single}},()=>null);
  const ownerSource=await readFile(new URL('../../../deepseek-harness/packages/client/ui-settings-general/src/client/index.ts',import.meta.url),'utf8');
  const registration=ownerSource.match(/ctx\.slots\.register\(\{\s*name: 'sidebar\.toggle\.badge'[\s\S]*?\}, DesktopUpdateBadge\)/u)?.[0];
  assert(registration,'the official settings registration is present');
  let disposeBadge;
  runInNewContext(registration,{ctx:{slots:{register:(options,view)=>{disposeBadge=core.register(options,view);}}},NS:'settings',desktopUpdate:{store:{}},connection:{state:{}},DesktopUpdateBadge:native});
  core.register({name:'sidebar.toggle.badge',locale:'another-plugin',priority:1},other);
  const [badge, otherBadge]=core.entries('sidebar.toggle.badge');
  assert.equal(badge.locale,'settings','the actual official registry exposes its declared locale');
  const originalInject=badge.inject;
  const ctx = {layout:{toggleSidebar(){}, selectPanel(){}},slots:{entries:core.entries.bind(core),subscribe:core.subscribe.bind(core),inject(){}},effect:effect=>cleanups.push(effect()),locale:{getLocale:()=>({active:'zh'}),translate:(_ns,key)=>key}};
  module.exports.mountShellUi(ctx);
  assert.equal(badge.component(),null);
  assert.equal(badge.inject,originalInject,'native service injection remains owned by its official registration');
  assert.equal(otherBadge.component,other,'other registrants keep their badge');

  const sectionIds=[], official=()=>null;
  const store={create:()=>({actions:{openSection:id=>sectionIds.push(id)}})};
  const registerShell = legacy => core.register({name:'sidebar.settings',locale:'settings',store,children:{
    'settings.launcher':single,
    ...(legacy ? {'settings.section':{kind:'list',scope:'root'}} : {'settings.notice':single}),
  }},official);
  assert.equal(settingsShell.openSettingsSection(core,'models'),false);
  for (const [legacy, id] of [[true,'models'],[false,'media']]) {
    const dispose=registerShell(legacy);
    const shell=settingsShell.findSettingsShell(core);
    await Promise.resolve();
    const close = () => {};
    const renderSlot = (name, owner, options) => {
      assert(Object.hasOwn(shell.children, name), 'only declared slots may be rendered');
      if (name === 'settings.section') {
        assert.equal(owner.close, close);
        assert.equal(options.only, id);
        return 'section slot';
      }
      return name;
    };
    const renderFactorySlot = (name, owner) => {
      assert.equal(name, 'settings.section.view');
      assert.equal(owner.id, id);
      assert.equal(owner.close, close);
      return 'section factory';
    };
    const view = shell.component({ renderSlot, renderFactorySlot, wide: true });
    assert.equal(view.type, SettingsRoot);
    assert.equal(view.props.wide, true);
    assert.equal(view.props.renderSlot('settings.launcher', {}), 'settings.launcher');
    assert.equal(view.props.renderSlot('settings.notice', {}), legacy ? undefined : 'settings.notice');
    assert.equal(view.props.renderFactorySlot('settings.section.view', { id, close }), legacy ? 'section slot' : 'section factory');
    assert.equal(settingsShell.openSettingsSection(core,id),true);
    assert.equal(sectionIds.at(-1),id);
    dispose();
    await Promise.resolve();
    assert.equal(shell.component,official);
    assert.equal(settingsShell.openSettingsSection(core,id),false);
  }
  registerShell(false);
  await Promise.resolve();
  for(const cleanup of cleanups.reverse()) cleanup?.();
  assert.equal(settingsShell.findSettingsShell(core).component,official);
  assert.equal(badge.component,native,'unloading BenchGo restores the official badge');
  cleanups.length=0;
  const stock={exports:{}};
  runInNewContext(transformSync(source,{loader:'jsx',format:'cjs'}).code,{module:stock,exports:stock.exports,dshDesktop:{updates:{open(){}}},require:id=>id==='react'?react:id==='./tools-page.jsx'?{mountToolsPage(){}}:id==='./settings-shell.mjs'?settingsShell:{AppFrame(){},SidebarRoot(){},SettingsRoot}});
  stock.exports.mountShellUi(ctx);
  assert.equal(badge.component,native,'stock Harness retains its update badge');
  assert.equal(otherBadge.component,other);
  for(const cleanup of cleanups.reverse()) cleanup?.();
  disposeBadge();
});

test('BenchGo skips only the browser preview notice and completes it once per mount', async () => {
  const { runInNewContext } = await import('node:vm');
  const shellSource = await readFile(new URL('../client/shell-ui.jsx', import.meta.url), 'utf8');
  const shellCode = (await transform(shellSource, { loader: 'jsx', format: 'cjs' })).code;
  const slot = 'settings.onboarding';

  for (const desktop of [false, true]) {
    const core = new SlotCore();
    core.register({ name: 'root', children: { [slot]: { kind: 'list', scope: 'root' } } }, () => null);
    const notice = () => 'Preview notice';
    const credential = () => 'Credentials';
    if (!desktop) core.register({ name: slot, id: 'welcome-notice', order: -100 }, notice);
    core.register({ name: slot, id: 'deepseek-official' }, credential);
    const effects = [];
    const ref = { current: false };
    const react = { useEffect: effect => effects.push(effect), useRef: () => ref };
    const shellModule = { exports: {} };
    runInNewContext(shellCode, {
      module: shellModule, exports: shellModule.exports,
      require: id => id === 'react' ? react : { mountToolsPage() {} },
      ...(desktop ? { dshDesktop: {} } : {}),
    });
    let dispose;
    shellModule.exports.mountShellUi({
      slots: { inject: (_slot, register) => { dispose = register(); }, register: core.register.bind(core) },
      effect() {},
    });

    const entries = core.entriesOfSlot(slot);
    assert.equal(entries.at(-1).component, credential);
    if (desktop) {
      assert.equal(entries.length, 1);
      continue;
    }

    assert.equal(entries.length, 2);
    const skip = entries[0].component;
    assert.notEqual(skip, notice);
    let completed = 0;
    assert.equal(skip({ complete: () => { completed++; } }), null);
    assert.equal(completed, 0);
    effects[0]();
    effects[0]();
    assert.equal(skip({ complete: () => { completed++; } }), null);
    effects[1]();
    assert.equal(completed, 1);
    dispose();
    assert.equal(core.entriesOfSlot(slot)[0].component, notice);
  }
});
