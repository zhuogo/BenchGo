import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { sharedUiStyles } from '../scripts/shared-ui.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const require = createRequire(new URL('../../../deepseek-harness/apps/web/package.json', import.meta.url));
const { chromium } = require('playwright');
const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH || [chromium.executablePath(), 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);

test('model picker fits the composer, renders four states and refreshes changed permissions', { skip: !executablePath }, async () => {
  const bundle = await build({ stdin: { resolveDir: root, loader: 'jsx', contents: `
    import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
    import {mountModelPicker,mountNativeActivity} from './plugins/base/client/model-picker.jsx';
    import {SessionMascotFrame} from './plugins/base/client/session-mascot.jsx';
    import {moduleSource} from './plugins/base/client/modules.mjs';
    import {UIIcon} from './plugins/base/client/iconsax.jsx';
    import {IconSendOutlineMedium,IconShieldOutlineMedium} from '@deepseek-ai/dsh-client-ui-primitives';
    import hostCss from './plugins/base/client/style.css';
    import mobileCss from './plugins/base/client/mobile-workbench.css';
    import voiceCss from './plugins/media/client/style.css';
    import tokens from './deepseek-harness/packages/client/ui-theme/src/styles/design-platform.css';
    import {installIconSprite} from './deepseek-harness/packages/client/ui-theme/src/client/icon-sprite.ts';
    import input from './deepseek-harness/packages/client/ui-conversation/src/client/skeleton/InputBar.module.css';
    import permission from './deepseek-harness/packages/client/ui-permission-presets/src/client/PermissionSelect.module.css';
    const components={},entries={},events={},cleanups=[];
    const ctx={
      effect:fn=>cleanups.push(fn()),on:(event,fn)=>events[event]=fn,remote:{$on:(event,fn)=>events[event]=fn},
      modelDirectories:{directoryFor:()=>({})},
      sessions:{subagentAddress:()=>undefined,binding:()=>({session:{projections:{faceOf:key=>key==='modelSelection'?selectionProjection:undefined}}})},
      slots:{inject:(_slot,fn)=>fn(),register:(entry,Component)=>{const key=entry.id==='commander-native-activity'?entry.id:entry.name;entries[key]=entry;components[key]=Component}},
    };
    installIconSprite(ctx);mountModelPicker(ctx);mountNativeActivity(ctx);moduleSource.update({base:true,harness:true});
    const groups=[{id:'Provider:Exact',name:'精确供应商',models:[{id:'Exact:Model/01',name:'测试模型',reasoning:{defaultEffort:'high',efforts:[{id:'off',name:'关闭'},{id:'low',name:'低'},{id:'high',name:'高'}]}}]}];
    const Picker=components['conversation.input.model'],Banner=components['conversation.input.dock'];
    const Activity=components['commander-native-activity'];
    const projectionListeners=new Set();
    let projected;
    const selectionProjection={
      getSnapshot:()=>projected,
      subscribe:listener=>{projectionListeners.add(listener);return()=>projectionListeners.delete(listener)},
    };
    const publishSelection=value=>{
      projected={next:value};
      for(const listener of projectionListeners) listener();
    };
    window.selections=[];window.directoryLoads=0;window.newSessions=0;
    window.invalidate=()=>events['settings/document-updated']('llm-deepseek');
    function App(){const [directory,setDirectory]=useState({status:'ready',groups,failures:[],current:{provider:'Provider:Exact',model:'Exact:Model/01'}}),[bound,setBound]=useState(false);
      const [locked,setLocked]=useState(false);
      window.bind=value=>setBound(value);
      window.setLayoutModel=(name,lock)=>flushSync(()=>{
        setLocked(lock);
        setDirectory(current=>({...current,groups:[{...groups[0],models:[{...groups[0].models[0],name}]}]}));
      });
      window.empty=()=>{publishSelection(null);setDirectory({status:'ready',groups:[],failures:[],current:null})};
      window.addModel=()=>flushSync(()=>setDirectory(current=>({...current,groups:current.groups.map(group=>({...group,models:[...group.models,{...group.models[0],id:'Exact/Model:02',name:'另一模型'}]}))})));
      window.expandEfforts=()=>setDirectory(current=>({...current,groups:current.groups.map(group=>({...group,models:group.models.map(model=>({...model,reasoning:{defaultEffort:'high',efforts:[
        {id:'off',name:'关闭'},{id:'minimal',name:'极低'},{id:'low',name:'低'},{id:'medium',name:'中'},{id:'high',name:'高'},
        {id:'xhigh',name:'极高'},{id:'max',name:'最高'},{id:'vendor-special',name:'自定义强度'}
      ]}}))}))}));
      window.refreshWithEffort=reasoningEffort=>setDirectory(current=>({
        ...current,status:'loading',current:{...current.current,reasoningEffort}
      }));
      window.removeMax=()=>setDirectory(current=>({...current,status:'ready',groups:current.groups.map(group=>({
        ...group,models:group.models.map(model=>({...model,reasoning:{defaultEffort:'low',efforts:model.reasoning.efforts.filter(effort=>effort.id!=='max')}})),
      }))}));
      const props={
        sessionId:bound?'bound':'fresh',available:true,useDirectory:()=>directory,
        selectionProjection:entries['conversation.input.model'].inject(bound?'bound':'fresh').selectionProjection,
        load:async()=>{window.directoryLoads++;return directory},
        binding:async()=>bound?{bound:true,id:'native',provider:'codex',route:{providerId:'Provider:Exact',model:'Exact:Model/01'}}:{bound:false},
        startNewSession:async()=>{window.newSessions++},
        select:async value=>{
          window.selections.push(value);
          if(window.holdSelection) await new Promise(resolve=>{window.releaseSelection=resolve});
          if(window.failSelection){window.failSelection=false;return {ok:false,error:{message:'测试保存失败'}}}
          events['settings/document-updated']('agent-default-model');
          if(window.holdSelection) {
            window.holdSelection=false;
            setDirectory(current=>({...current,status:'loading'}));
            window.projectSelection=()=>{
              publishSelection(value);
              setDirectory(current=>({...current,status:'ready',current:value}));
            };
          } else {
            publishSelection(value);
            setDirectory(current=>({...current,current:value}));
          }
          return {ok:true};
        },openSettingsSection(id){window.openedSettings=id}
      };
      return <><style>{tokens}{hostCss}{voiceCss}{mobileCss}</style><SessionMascotFrame hero><main data-composer-seat>
        <div data-fixture-composer-stack style={{display:'flex',flexDirection:'column',gap:6,'--dsh-composer-card-max-width':'952px'}}>
        <Banner {...props}/>
        <Activity sessionId={props.sessionId}/>
        <div className={input.root + ' ' + input.hero} style={directory.groups.length ? {'--dsh-composer-side-clearance':'0px'} : undefined}>
        <div className={input.card} data-composer-card>
          <textarea className={input.input} aria-label="消息草稿" placeholder="输入消息" />
          <div className={input.row} data-fixture-row>
            <div className={input.tools}>
              <button className={input.add} aria-label="添加"><UIIcon name="plus" size={14} /></button>
              <div className={input.modes}><button className={permission.trigger} aria-label="权限">
                <span className={permission.triggerIcon}><IconShieldOutlineMedium size={14} /></span>
                <span className={permission.triggerLabel}>询问权限</span>
                <span className={permission.chevron}><UIIcon name="chevronDown" size={14} /></span>
              </button></div>
            </div>
            <div className={input.trailing}>
              <div className={input.standardControls}><Picker {...props} locked={locked}/></div>
              <div className={input.activity}><div className="voice-activity">
                {[['听写','mic'],['朗读','volume'],['通话','mobile']].map(([label,icon])=><button key={label} className="voice-icon-button" aria-label={label} data-available="true"><UIIcon name={icon} size={16} /></button>)}
              </div></div>
              <button className={input.primary} aria-label="发送"><IconSendOutlineMedium size={16} /></button>
            </div>
          </div>
        </div></div></div>
      </main></SessionMascotFrame></>;
    }
    createRoot(document.getElementById('root')).render(<App/>);
  ` }, bundle: true, write: false, outdir: join(root, 'artifacts/unused-model-picker'), format: 'iife', jsx: 'automatic',
    nodePaths: [join(root, 'plugins/base/node_modules'), join(root, 'deepseek-harness/apps/web/node_modules')],
    alias: { react: dirname(require.resolve('react/package.json')), 'react-dom': dirname(require.resolve('react-dom/package.json')) },
    loader: { '.css': 'text', '.module.css': 'local-css', '.svg': 'text' }, plugins: [{ name: 'official-picker-primitives', setup(build) {
      build.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives(\/client)?$/ }, () => ({ path: 'primitives', namespace: 'official-source' }));
      build.onLoad({ filter: /.*/, namespace: 'official-source' }, () => ({ loader: 'ts', resolveDir: root, contents: `export {Tooltip} from './deepseek-harness/packages/client/ui-primitives/src/client/Tooltip.tsx';export * from './deepseek-harness/packages/client/ui-primitives/src/client/icons/index.tsx';` }));
    } }, sharedUiStyles()], define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'silent' });
  const composerCss = bundle.outputFiles.find(file => file.path.endsWith('.css')).text;
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${composerCss}body{font-family:var(--dsw-font-family,Arial,sans-serif);color:#202124;background:#fff;margin:0}main{padding-block:40px;margin-inline:auto;width:min(100%,680px);--dsh-composer-side-clearance:16px}main:has(.cmd-model-empty){width:100%}main textarea{background:transparent;border:0;resize:none}button,input,textarea{font:inherit}@media(max-width:600px){main{--dsh-composer-side-clearance:8px}}</style></head><body><div id="root"></div><script>${bundle.outputFiles.find(file => file.path.endsWith('.js')).text.replaceAll('</script', '<\\/script')}</script></body></html>`;
  const browser = await chromium.launch({ headless: true, executablePath });
  const screenshots = process.env.BENCHGO_MODEL_PICKER_SCREENSHOTS;
  if (screenshots) await mkdir(screenshots, { recursive: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
    const errors = []; page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(7000);
    let requests = 0, fail = false, empty = false, release, activityRunning = true;
    let gate = new Promise(resolve => { release = resolve; });
    await page.route('**/*', async route => {
      if (route.request().url() === 'http://localhost/') return route.fulfill({ contentType: 'text/html', body: html });
      if (route.request().url().endsWith('/api/commander/tooling')) {
        requests++; await gate;
        return route.fulfill(fail ? { status: 503, json: { error: '目录服务暂时不可用' } } : { json: { tools: [], routes: [], providers: empty ? [] : [{ id: 'Provider:Exact', name: '精确供应商', tools: ['deepseek'] }] } });
      }
      if (route.request().url().endsWith('/api/commander')) {
        const { action, after } = route.request().postDataJSON();
        return route.fulfill({ json: action === 'binding' ? { bound: true, id: 'native' } : {
          cursor: 1, session: { provider: 'codex', status: activityRunning ? 'running' : 'completed' },
          events: after ? [] : [{ type: 'item', data: { item: { type: 'reasoning' } } }],
        } });
      }
      return route.abort();
    });
    const shot = async name => { if (screenshots) await page.screenshot({ path: join(screenshots, `${name}.png`), animations: 'disabled' }); };
    await page.goto('http://localhost/');
    const row = page.locator('[data-fixture-row]');
    const trigger = page.locator('.cmd-model-trigger');
    await trigger.waitFor();
    const activity = page.getByRole('region', { name: '原生工具活动' });
    await activity.getByText('运行中').waitFor();
    for (const width of [1100, 320]) {
      await page.setViewportSize({ width, height: 800 });
      const layout = await activity.evaluate(panel => {
        const bounds = panel.getBoundingClientRect();
        const stack = panel.parentElement.getBoundingClientRect();
        return { inset: bounds.left - stack.left, centered: Math.abs(bounds.left - stack.left - (stack.right - bounds.right)) < 1,
          styled: getComputedStyle(panel).borderTopWidth === '1px' && getComputedStyle(panel.querySelector('ol')).overflowY === 'auto' };
      });
      assert(layout.inset > 0 && layout.centered && layout.styled, JSON.stringify({ width, ...layout }));
    }
    activityRunning = false;
    await activity.waitFor({ state: 'hidden' });
    const longModel = 'opaque:deepseek-v4.1-flash-with-a-very-long-provider-model-id';
    for (const { width, zoom, name, locked = false } of [
      { width: 680, zoom: 1, name: '测试模型' },
      { width: 560, zoom: 1.5, name: '测试模型' },
      { width: 580, zoom: 1.5, name: '测试模型' },
      { width: 600, zoom: 1.5, name: '测试模型' },
      { width: 320, zoom: 1, name: longModel },
      { width: 320, zoom: 1, name: longModel, locked: true },
    ]) {
      await page.setViewportSize({ width: width === 320 ? 320 : 1100, height: 800 });
      await page.evaluate(({ width, zoom, name, locked }) => {
        const surface = document.querySelector('main');
        surface.style.width = width + 'px';
        surface.style.zoom = zoom;
        window.setLayoutModel(name, locked);
      }, { width, zoom, name, locked });
      const layout = await row.evaluate(element => {
        const button = element.querySelector('.cmd-model-trigger');
        const caption = button.querySelector('.cmd-model-caption');
        const chip = button.getBoundingClientRect();
        const rowBounds = element.getBoundingClientRect();
        const controls = [...element.querySelectorAll('button')].map(control => control.getBoundingClientRect());
        const [brand, caret] = [...button.children].filter(child => child !== caption).map(child => child.getBoundingClientRect());
        const style = getComputedStyle(button);
        const horizontalChrome = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + 2 * parseFloat(style.columnGap);
        const text = document.createRange();
        text.selectNodeContents(caption);
        return {
          cardWidth: element.parentElement.clientWidth,
          compactWidth: brand.width + caret.width + text.getBoundingClientRect().width + horizontalChrome * parseFloat(getComputedStyle(element.closest('main')).zoom),
          buttonWidth: chip.width,
          textWidth: caption.clientWidth,
          fullTextWidth: caption.scrollWidth,
          textOverflow: getComputedStyle(caption).textOverflow,
          iconsFit: brand.width >= 16 && caret.width >= 14 && brand.left >= chip.left && caret.right <= chip.right + 1,
          oneLine: controls.every(control => control.width > 0 && Math.abs(control.y + control.height / 2 - chip.y - chip.height / 2) < 3),
          disjoint: controls.every((control, index) => !index || control.left >= controls[index - 1].right - 1),
          sendInset: rowBounds.right - controls.at(-1).right,
          wrapped: button.parentElement.tagName === 'SPAN' && button.parentElement.tabIndex === 0,
        };
      });
      const label = `${width}px / ${zoom * 100}% / ${locked ? 'locked' : 'enabled'}`;
      assert.equal(layout.cardWidth, width, label);
      assert(layout.oneLine && layout.disjoint && layout.sendInset >= 0 && layout.sendInset <= 12, `${label}: controls stay on one line with send on the right`);
      assert(layout.iconsFit, `${label}: provider mark and caret fit inside the model button`);
      assert.equal(layout.wrapped, locked, `${label}: disabled trigger keeps its focusable tooltip anchor`);
      if (width === 320) {
        assert(layout.textWidth > 0 && layout.textWidth < layout.fullTextWidth, `${label}: model name has room to truncate`);
        assert.equal(layout.textOverflow, 'ellipsis');
        assert((await trigger.getAttribute('aria-label')).includes(longModel));
      } else {
        assert(Math.abs(layout.buttonWidth - layout.compactWidth) <= 2, `${label}: button width ${layout.buttonWidth} should match its content ${layout.compactWidth}`);
      }
      await shot(`composer-${width}-${locked ? 'locked' : 'enabled'}`);
      if (locked) {
        await trigger.locator('..').focus();
        await page.getByRole('tooltip').filter({ hasText: longModel }).waitFor();
        await shot('composer-320-locked-tooltip');
      }
    }
    await page.setViewportSize({ width: 1100, height: 800 });
    await page.evaluate(() => {
      document.querySelector('main').removeAttribute('style');
      window.setLayoutModel('测试模型', false);
    });
    await page.locator('.cmd-model-trigger').click();
    await page.getByRole('status', { name: '正在加载模型目录' }).waitFor();
    assert.notEqual(await page.locator('.cmd-model-loading-overlay').evaluate(element => getComputedStyle(element).backgroundColor), 'rgba(0, 0, 0, 0)', 'initial loading surface does not overlap the pending options');
    assert.equal(requests, 1, 'picker and empty banner share the initial request'); await shot('loading');
    release();
    const dialog = page.getByRole('dialog', { name: '工具与模型' });
    await page.waitForFunction(() => document.querySelector('.cmd-model-popup')?.getAttribute('aria-busy') === 'false');
    const firstProvider = dialog.locator('.cmd-model-provider').first();
    assert.match(await firstProvider.innerText(), /RouterGo.*配置 RouterGo/s);
    assert(await firstProvider.isDisabled());
    await dialog.getByRole('searchbox', { name: '搜索供应商' }).fill('精确供应商');
    assert.equal(await firstProvider.locator('[data-provider-brand=routergo] img').count(), 1);
    await page.getByRole('button', { name: /精确供应商 1 个模型/ }).click();
    assert.equal(await dialog.getByRole('menuitemradio', { name: '测试模型', exact: true }).innerText(), '测试模型');
    await shot('model-options');
    await page.getByRole('button', { name: '置顶模型', exact: true }).click();
    assert.equal(requests, 1, 'pinning is local');
    await page.keyboard.press('Escape'); await page.locator('.cmd-model-trigger').click();
    await page.waitForFunction(() => document.querySelector('.cmd-model-popup')?.getAttribute('aria-busy') === 'false');
    assert.equal(requests, 1, 'reopening reuses the successful catalog'); await shot('data');
    const effort = page.getByRole('radiogroup', { name: '推理强度' });
    const low = effort.getByRole('radio', { name: '低', exact: true });
    const high = effort.getByRole('radio', { name: '高', exact: true });
    const off = effort.getByRole('radio', { name: '关闭', exact: true });
    assert.equal(await high.getAttribute('aria-checked'), 'true');
    assert.equal(await off.locator('.cmd-model-effort-icon svg').first().isVisible(), true);
    assert.equal(await low.locator('[data-filled]').count(), 2);
    assert.equal(await high.locator('[data-filled]').count(), 4);
    assert.equal(await high.evaluate(element => getComputedStyle(element).fontSize), '13px');
    assert((await effort.boundingBox()).height <= 36, 'ordinary three-level control stays compact');
    assert.equal(await page.evaluate(() => window.directoryLoads), 0, 'reopening does not reload the official directory');
    gate = new Promise(resolve => { release = resolve; }); fail = true;
    await page.evaluate(() => window.invalidate());
    await page.getByText('正在更新模型目录…', { exact: true }).waitFor();
    assert.equal(await dialog.getByRole('button', { name: /精确供应商 1 个模型/ }).isDisabled(), true);
    assert.equal(await effort.getAttribute('aria-disabled'), 'true');
    await shot('refreshing'); release();
    await page.getByRole('alert').filter({ hasText: '目录服务暂时不可用' }).waitFor(); await shot('error');
    fail = false;
    await page.getByRole('button', { name: '重试', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.cmd-model-popup')?.getAttribute('aria-busy') === 'false');
    assert.equal(requests, 3, 'one failed refresh and one explicit retry');
    await page.evaluate(() => { window.addModel(); window.holdSelection = true; });
    await page.getByRole('button', { name: /精确供应商 2 个模型/ }).click();
    await dialog.getByRole('searchbox', { name: '搜索模型' }).fill('Exact/Model:02');
    await dialog.getByRole('menuitemradio', { name: '另一模型', exact: true }).click();
    await page.waitForFunction(() => typeof window.releaseSelection === 'function');
    assert.match(await trigger.innerText(), /另一模型/, 'model preview updates before the save returns');
    assert.deepEqual(await page.evaluate(() => window.selections), [{ provider: 'Provider:Exact', model: 'Exact/Model:02', reasoningEffort: 'high' }]);
    await page.evaluate(() => { window.releaseSelection(); });
    await dialog.waitFor({ state: 'hidden' });
    await page.locator('.cmd-model-trigger').click();
    assert.equal(await dialog.getAttribute('aria-busy'), 'false', 'default persistence did not invalidate the catalog');
    assert.match(await trigger.innerText(), /另一模型/, 'pending official projection keeps the selected model visible');
    await page.evaluate(() => window.projectSelection());
    const start = await high.boundingBox(), end = await low.boundingBox();
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 4 });
    await page.mouse.up();
    assert.equal(await page.evaluate(() => window.selections.length), 1, 'dragging across buttons does not switch effort');

    await page.evaluate(() => {
      window.holdSelection = true;
      window.effortAnimations = [];
      const surface = document.querySelector('.cmd-model-effort-highlight > span');
      const animate = surface.animate.bind(surface);
      surface.animate = (...args) => {
        const animation = animate(...args);
        window.effortAnimations.push(animation.effect.getTiming().duration);
        return animation;
      };
    });
    await low.click();
    assert.equal(await low.getAttribute('aria-checked'), 'true', 'effort changes before the save returns');
    assert.match(await trigger.innerText(), /另一模型 · 低/);
    assert.deepEqual(await page.evaluate(() => window.effortAnimations), [220]);
    assert.equal(await dialog.getAttribute('aria-busy'), 'false');
    await page.evaluate(() => window.releaseSelection());
    await page.waitForFunction(() => document.querySelector('.cmd-model-effort-track').getAttribute('aria-disabled') === 'false');
    assert.equal(await low.getAttribute('aria-checked'), 'true', 'default persistence does not roll back the visible effort');
    await page.evaluate(() => window.projectSelection());
    await page.keyboard.press('Escape');
    await trigger.click();
    assert.equal(await low.getAttribute('aria-checked'), 'true', 'reopening retains the saved effort');

    await low.focus();
    await page.keyboard.press('Home');
    assert.equal(await off.getAttribute('aria-checked'), 'true');
    await page.keyboard.press('End');
    assert.equal(await high.getAttribute('aria-checked'), 'true');
    assert.deepEqual(await page.evaluate(() => window.selections.slice(-3)), [
      { provider: 'Provider:Exact', model: 'Exact/Model:02', reasoningEffort: 'low' },
      { provider: 'Provider:Exact', model: 'Exact/Model:02', reasoningEffort: 'off' },
      { provider: 'Provider:Exact', model: 'Exact/Model:02', reasoningEffort: 'high' },
    ]);
    await page.evaluate(() => { window.failSelection = true; });
    await page.keyboard.press('Home');
    await page.getByRole('alert').filter({ hasText: '测试保存失败' }).waitFor();
    assert.equal(await high.getAttribute('aria-checked'), 'true', 'a failed save rolls back the choice');
    assert.equal(requests, 3, 'switching models and efforts adds no BenchGo catalog requests');
    assert.equal(await page.evaluate(() => window.directoryLoads), 1, 'only explicit retry loads the official directory');
    let savedCount = await page.evaluate(() => window.selections.length);
    for(const [name,width,dark,reduced] of [['desktop-dark',1100,true,'no-preference'],['narrow-dark-reduced',390,true,'reduce'],['narrow-light',390,false,'no-preference']]){
      await page.setViewportSize({width,height:800});await page.emulateMedia({reducedMotion:reduced});
      await page.evaluate(dark=>{document.body.toggleAttribute('data-ds-dark-theme',dark);document.body.style.background=dark?'#19191b':'#fff';document.body.style.color=dark?'#ededee':'#202124'},dark);
      await page.waitForFunction(() => {
        const bounds = document.querySelector('.cmd-model-popup')?.getBoundingClientRect();
        return bounds && bounds.left >= 0 && bounds.right <= innerWidth + 1;
      });
      const surface=await dialog.boundingBox(),handle=await effort.boundingBox();
      assert(surface.x>=0&&surface.x+surface.width<=width+1,'model popup fits '+name);assert(handle.width>100,'effort control remains usable '+name);
      if(dark)assert.notEqual(await page.locator('.cmd-model-provider-card').evaluate(element=>getComputedStyle(element).backgroundColor),'rgb(255, 255, 255)','official dark tokens reach the popup');
      if (reduced === 'reduce') {
        await low.click();
        assert.equal(await low.getAttribute('aria-checked'), 'true');
        assert.equal(await effort.evaluate(element => element.getAnimations({ subtree: true }).length), 0, 'reduced motion switches instantly');
        savedCount++;
      }
      await shot(name);
    }
    await page.setViewportSize({ width: 320, height: 800 });
    await page.evaluate(() => window.expandEfforts());
    await effort.getByRole('radio', { name: '自定义强度' }).waitFor();
    assert.equal(await effort.locator('.cmd-model-effort-icon').count(), 8);
    assert.equal(await effort.getByRole('radio', { name: '最高' }).locator('[data-filled]').count(), 6);
    assert(await effort.getByRole('radio').evaluateAll(buttons => buttons.every(button => {
      const buttonBox = button.getBoundingClientRect();
      const text = button.querySelector('.cmd-model-effort-label').getBoundingClientRect();
      const icon = button.querySelector('.cmd-model-effort-icon').getBoundingClientRect();
      return icon.bottom <= text.top && text.left >= buttonBox.left && text.right <= buttonBox.right;
    })), 'every level keeps its icon and label within its own segment at 320px');
    await shot('narrow-dense');
    await high.click();
    await effort.getByRole('radio', { name: '高', exact: true, checked: true }).waitFor();
    await page.evaluate(() => window.refreshWithEffort('low'));
    assert.equal(await high.getAttribute('aria-checked'), 'true', 'a catalog refresh cannot overwrite the saved high effort');
    const max = effort.getByRole('radio', { name: '最高', exact: true });
    await max.click();
    await effort.getByRole('radio', { name: '最高', exact: true, checked: true }).waitFor();
    await page.evaluate(() => window.refreshWithEffort('low'));
    assert.equal(await max.getAttribute('aria-checked'), 'true', 'a catalog refresh cannot overwrite the saved max effort');
    assert.deepEqual(await page.evaluate(() => window.selections.slice(-2).map(choice => choice.reasoningEffort)), ['high', 'max']);
    await page.evaluate(() => window.removeMax());
    await page.getByRole('alert').filter({ hasText: '当前模型不支持已保存的推理档位 max' }).waitFor();
    assert.equal(await low.getAttribute('aria-checked'), 'false', 'a missing saved effort is not presented as low');
    savedCount += 2;
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.bind(true));
    await page.locator('.cmd-model-trigger').click();
    assert.equal(await page.getByRole('button', { name: '选择 Harness 工具' }).isDisabled(), true);
    await page.getByRole('button', { name: '新建会话切换 Harness 或供应商' }).click();
    assert.equal(await page.evaluate(() => window.newSessions), 1);
    assert.equal(await page.evaluate(() => window.selections.length), savedCount);
    empty = true; await page.evaluate(() => { window.bind(false); window.empty(); window.invalidate(); });
    await page.getByText('无模型可用，请先配置模型供应商', { exact: true }).waitFor();
    const dock = page.locator('[data-model-setup-dock]');
    const mascot = dock.locator('.bg-session-mascot[data-motion=on]');
    const configure = dock.getByRole('button', { name: '前往配置模型供应商' });
    const originalViewport = page.viewportSize();
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await mascot.waitFor();
      const layout = await mascot.evaluate(node => {
        const dock = node.parentElement;
        const card = dock.parentElement.querySelector('[data-composer-card]');
        const art = node.querySelector('svg');
        const animations = node.getAnimations({ subtree: true });
        const dockTop = dock.getBoundingClientRect().top;
        const closest = Math.min(...[180, 700, 10300, 18300, 23100].map(time => {
          for (const animation of animations) {
            animation.pause();
            animation.currentTime = time;
          }
          return dockTop - art.getBoundingClientRect().bottom;
        }));
        const cardBounds = card.getBoundingClientRect();
        const dockBounds = dock.getBoundingClientRect();
        return { closest, edge: cardBounds.top - dockBounds.bottom,
          left: cardBounds.left - dockBounds.left, right: cardBounds.right - dockBounds.right };
      });
      assert(layout.closest > 0 && Math.abs(layout.edge) < 1, JSON.stringify({ width, ...layout }));
      const card = await page.locator('[data-composer-card]').boundingBox();
      assert(Math.abs(layout.left + card.width * .06) < 1 && Math.abs(layout.right - card.width * .06) < 1,
        `Notice is centered at 88% of the native composer: ${JSON.stringify({ width, ...layout })}`);
      await shot(`model-setup-${width}`);
      await configure.click();
      assert.equal(await page.evaluate(() => window.openedSettings), 'models');
    }
    await page.setViewportSize(originalViewport);
    await page.locator('.cmd-model-trigger').click();
    await page.getByText('请先在模型设置中添加供应商', { exact: true }).waitFor(); await shot('empty');
    assert.equal(requests, 4); assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
