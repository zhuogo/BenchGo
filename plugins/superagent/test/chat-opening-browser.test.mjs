import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sharedUiStyles } from '../../base/scripts/shared-ui.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const require = createRequire(new URL('../../../deepseek-harness/apps/web/package.json', import.meta.url));
const { chromium } = require('playwright');
const { build } = createRequire(new URL('../../base/package.json', import.meta.url))('esbuild');
const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH || [chromium.executablePath(), 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);

async function fixture() {
  const bundle = await build({ stdin: { resolveDir: root, loader: 'jsx', contents: `
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {AssistantPage,mountAssistant,openAssistantThread,openAssistantTab} from './plugins/superagent/client/index.jsx';
    import {AssistantConversation} from './plugins/superagent/client/conversation.jsx';
    import {installIconSprite} from './deepseek-harness/packages/client/ui-theme/src/client/icon-sprite.ts';
    import css from './plugins/superagent/client/style.css';
    import hostCss from './plugins/base/client/style.css';
    import tokens from './deepseek-harness/packages/client/ui-theme/src/styles/design-platform.css';
    import themeBase from './deepseek-harness/packages/client/ui-theme/src/styles/base.css';
    installIconSprite({effect:fn=>fn(),on(){}},undefined);
    const root=createRoot(document.getElementById('root'));let serial=0;
    const pending=new Promise(()=>{}),info={activePanelId:'benchgo-assistant'};
    const ctx={inject:()=>({dispose(){}}),layout:{selectPanel(){},panelInfo:{getSnapshot:()=>info,subscribe:()=>()=>{}}}},
      SessionProvider=({children})=>children;
    window.fetch=async(_url,options)=>{
      const {action}=JSON.parse(options.body);
      if(action==='ensure')return pending;
      return new Response(JSON.stringify({config:{revision:1,models:[{providerId:'opaque',modelId:'exact'}]},state:{threads:[]}}),{status:200});
    };
    window.renderOpening=thread=>{openAssistantThread(ctx,thread);root.render(<React.Fragment key={++serial}><style>{css}</style><AssistantPage ctx={ctx} SessionProvider={SessionProvider} renderSlot={()=>null}/></React.Fragment>)};
    window.renderConnection=(mode='loading')=>{
      let attempts=0;
      const current={...ctx,sessions:{retain:()=>({ready:mode==='loading'?pending:mode==='error'&&++attempts===1?Promise.reject(Error('offline')):Promise.resolve(),release(){}})},uiConversation:{binding:()=>({activate(){}})}};
      const renderSlot=()=> <div className='host-content'><div className='fixture-feed' aria-label='聊天记录'>{mode==='empty'?<div className='fixture-empty' role='status'><strong>开始对话</strong><p>在下方输入消息。</p></div>:Array.from({length:40},(_,i)=><p key={i}>消息 {i+1}：聊天内容可以正常滚动。</p>)}</div><div className='fixture-composer'>输入消息</div></div>;
      root.render(<React.Fragment key={++serial}><style>{css}</style><div className='ba-root'><main className='ba-main'><AssistantConversation active={false} ctx={current} sessionId='session' SessionProvider={SessionProvider} renderSlot={renderSlot}/></main></div></React.Fragment>);
    };
    let mountCleanups=[],Mounted,mainKey=0,panel={activePanelId:null},navigation=new AbortController();
    const listeners=new Set(),once=callback=>{let done=false;return()=>{if(!done){done=true;callback?.();}}};
    const paint=()=>root.render(Mounted&&panel.activePanelId==='benchgo-assistant'?<Mounted key={mainKey} ctx={mountedCtx} SessionProvider={SessionProvider} renderSlot={()=>null}/>:<div data-native-workspace>Harness 原生会话</div>);
    const mountedCtx={inject:()=>({dispose(){}}),remote:{$on(){}},effect:fn=>{const dispose=once(fn());mountCleanups.push(dispose);return dispose;},
      layout:{panelInfo:{getSnapshot:()=>panel,subscribe:fn=>{listeners.add(fn);return()=>listeners.delete(fn);}},
        selectPanel:id=>{navigation.abort();panel={activePanelId:id};for(const listener of listeners)listener();paint();},
        beginNavigation:()=>{navigation.abort();navigation=new AbortController();return navigation.signal;}},
      slots:{entries:()=>[],subscribe:()=>()=>{},inject:(_name,fn)=>{const dispose=once(fn());mountCleanups.push(dispose);return dispose;},register:(options,Component)=>{
        if(options.name!=='main')return()=>{};
        Mounted=Component;mainKey++;paint();return()=>{Mounted=null;paint();};
      }}};
    window.mountAssistantFixture=()=>{if(!document.getElementById('host-styles')){const style=document.createElement('style');style.id='host-styles';style.textContent=tokens+themeBase+hostCss;document.head.append(style);}mountAssistant(mountedCtx);};
    window.unmountAssistantFixture=()=>{for(const dispose of mountCleanups.splice(0).reverse())dispose();};
    window.chooseAssistantThread=id=>openAssistantThread(mountedCtx,id);
    window.chooseAssistantTab=tab=>openAssistantTab(mountedCtx,tab);
    window.leaveAssistant=id=>mountedCtx.layout.selectPanel(id);
  ` }, bundle: true, write: false, format: 'iife', jsx: 'automatic', outdir: join(root, 'artifacts/unused-chat-opening-test'),
    nodePaths: [join(root, 'plugins/base/node_modules'), join(root, 'deepseek-harness/apps/web/node_modules')],
    alias: { react: dirname(require.resolve('react/package.json')), 'react-dom': dirname(require.resolve('react-dom/package.json')),
      '@deepseek-ai/dsh-client-ui-primitives': join(root, 'deepseek-harness/packages/client/ui-primitives/src/client/index.ts'),
      '@deepseek-ai/dsh-client-ui-primitives/client': join(root, 'deepseek-harness/packages/client/ui-primitives/src/client/index.ts'),
      '@deepseek-ai/dsh-util-workspace-path': join(root, 'deepseek-harness/packages/util/workspace-path/src/index.ts'),
      '@deepseek-ai/dsh-api-gateway/client': join(root,'deepseek-harness/packages/api/gateway/lib/client.node.js') },
    plugins: [{ name: 'opening-fixture', setup(build) {
      build.onLoad({filter:/superagent[\\/]client[\\/]index\.jsx$/},async({path})=>({contents:await readFile(path,'utf8')+'\nexport {openAssistantThread,openAssistantTab};',loader:'jsx'}));
      build.onLoad({filter:/superagent[\\/]client[\\/]activity-panel\.jsx$/},()=>({contents:'import React from "react";export const ActivityProvider=({children})=><>{children}</>;export const ActivityPanel=()=>null;export const ActivityTrigger=()=>null;',loader:'jsx'}));
      build.onLoad({filter:/superagent[\\/]client[\\/](?:notification-sound-runtime\.mjs|activity-remote\.jsx|session-role-controls\.jsx|channel-session\.jsx)$/},({path})=>({contents:'export function '+({ 'notification-sound-runtime.mjs':'mountReplySound','activity-remote.jsx':'mountAssistantActivity','session-role-controls.jsx':'mountSessionRoleControls','channel-session.jsx':'registerChannelMessages' }[path.split(/[\\/]/).at(-1)])+'(){}',loader:'jsx'}));
    } },sharedUiStyles()], loader: {'.css':'text','.module.css':'local-css','.svg':'text','.woff2':'dataurl','.woff':'dataurl','.ttf':'dataurl'}, define:{'process.env.NODE_ENV':'"production"'},logLevel:'silent' });
  const script=bundle.outputFiles.find(file=>file.path.endsWith('.js')).text;
  const styles=bundle.outputFiles.filter(file=>file.path.endsWith('.css')).map(file=>file.text).join('\n');
  return `<!doctype html><html lang='zh-CN'><head><base href='http://localhost/'><meta charset='utf-8'><style>${styles}
    :root{--dsw-alias-bg-base:#fff;--dsw-alias-label-primary:#242424;--dsw-alias-label-secondary:#797b83}body[data-dark]{--dsw-alias-bg-base:#191a1e;--dsw-alias-label-primary:#ededee;--dsw-alias-label-secondary:#a3a5af}body{margin:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:14px/1.6 Arial,sans-serif}#shell{height:100dvh;display:flex;flex-direction:column}#titlebar{height:48px;flex:none;border-bottom:1px solid #8882;padding:12px;box-sizing:border-box}#root{display:flex;flex-direction:column;flex:1;min-height:0}.host-content{display:flex;flex-direction:column;flex:1;min-height:0}.fixture-feed{flex:1;min-height:0;overflow:auto;padding:16px}.fixture-composer{flex:none;padding:24px;border-top:1px solid #8882}.fixture-empty{height:100%;display:flex;align-items:center;justify-content:center;flex-direction:column}
    </style></head><body><div id='shell'><div id='titlebar'>BenchGo</div><div id='root'></div></div><script>${script.replaceAll('</script','<\\/script')}</script></body></html>`;
}

test('main and side chat opening states center in remaining panel height and release the area to the host content', { skip: !executablePath && 'Chromium/Edge required' }, async()=>{
  const browser=await chromium.launch({headless:true,executablePath}), screenshots=process.env.BENCHGO_CHAT_OPENING_SCREENSHOTS;
  if(screenshots)await mkdir(screenshots,{recursive:true});
  try{
    const page=await browser.newPage({reducedMotion:'reduce'}),errors=[];page.setDefaultTimeout(5000);page.on('pageerror',error=>errors.push(error.message));
    await page.setContent(await fixture());
    for(const width of [1440,390])for(const dark of [false,true]){
      await page.setViewportSize({width,height:800});await page.evaluate(dark=>document.body.toggleAttribute('data-dark',dark),dark);
      const capture=async name=>{if(screenshots)await page.screenshot({path:join(screenshots,`${name}-${width}-${dark?'dark':'light'}.png`)});};
      const centered=async label=>{
        const status=page.getByRole('status',{name:label,exact:true});await status.waitFor();
        const rects=await status.evaluate(node=>{const text=node.querySelector('.bg-loading-text').getBoundingClientRect(),panel=document.querySelector('.ba-main').getBoundingClientRect();return {dx:Math.abs(text.x+text.width/2-panel.x-panel.width/2),dy:Math.abs(text.y+text.height/2-panel.y-panel.height/2)}});
        assert(rects.dx<2&&rects.dy<2,JSON.stringify({label,width,dark,...rects}));
      };
      for(const thread of ['main','side']){await page.evaluate(thread=>window.renderOpening(thread),thread);await centered(thread==='main'?'正在打开主聊天':'正在打开旁聊');await capture('opening-'+thread);}
      await page.evaluate(()=>window.renderConnection('loading'));await centered('正在连接聊天');await capture('loading');
      await page.evaluate(()=>window.renderConnection('error'));
      const failure=page.getByRole('alert').filter({hasText:'聊天暂未连接'});
      await failure.getByRole('button',{name:'重新连接'}).waitFor();
      const alignment=await failure.evaluate(node=>{
        const notice=node.getBoundingClientRect(),panel=node.closest('.ba-main').getBoundingClientRect();
        return [Math.abs(notice.x+notice.width/2-panel.x-panel.width/2),Math.abs(notice.y+notice.height/2-panel.y-panel.height/2)];
      });
      assert(alignment.every(offset=>offset<2),JSON.stringify({width,dark,alignment}));
      assert.equal(await page.getByLabel('聊天记录',{exact:true}).count(),0);
      await capture('error');
      await failure.getByRole('button',{name:'重新连接'}).click();
      await page.getByLabel('聊天记录',{exact:true}).waitFor();
      await failure.waitFor({state:'detached'});
      await page.evaluate(()=>window.renderConnection('empty'));await page.getByText('开始对话',{exact:true}).waitFor();assert.equal(await page.locator('.ba-resource-initial').count(),0);await capture('empty');
      await page.evaluate(()=>window.renderConnection('data'));await page.getByText('消息 40：聊天内容可以正常滚动。',{exact:true}).waitFor();
      assert(await page.locator('.fixture-feed').evaluate(node=>node.scrollHeight>node.clientHeight));await page.locator('.fixture-feed').evaluate(node=>node.scrollTop=node.scrollHeight);assert(await page.locator('.fixture-feed').evaluate(node=>node.scrollTop>0));
      const composer=await page.locator('.fixture-composer').boundingBox();assert(composer.y+composer.height<=801);await capture('data');
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&document.documentElement.scrollHeight<=innerHeight));
    }
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('mounted assistant restores its side chat and resource tab after scope reload without stealing later navigation', { skip: !executablePath && 'Chromium/Edge required' }, async()=>{
  const browser=await chromium.launch({headless:true,executablePath});
  try{
    const page=await browser.newPage(),errors=[];page.setDefaultTimeout(5000);page.on('pageerror',error=>errors.push(error.message));
    await page.setContent(await fixture());
    await page.evaluate(()=>window.mountAssistantFixture());
    await page.getByRole('status',{name:'正在打开主聊天',exact:true}).waitFor();
    await page.evaluate(()=>window.chooseAssistantThread('server-side'));
    await page.getByRole('status',{name:'正在打开旁聊',exact:true}).waitFor();
    await page.evaluate(()=>window.unmountAssistantFixture());
    await page.getByText('Harness 原生会话',{exact:true}).waitFor();
    await page.evaluate(()=>window.mountAssistantFixture());
    await page.getByRole('status',{name:'正在打开旁聊',exact:true}).waitFor();
    const screenshots=process.env.BENCHGO_CHAT_OPENING_SCREENSHOTS;
    if(screenshots){await mkdir(screenshots,{recursive:true});await page.screenshot({path:join(screenshots,'restored-side-chat.png')});}
    await page.evaluate(()=>window.chooseAssistantTab('goals'));
    await page.getByRole('region',{name:'目标清单',exact:true}).waitFor();
    await page.evaluate(()=>window.unmountAssistantFixture());
    await page.getByText('Harness 原生会话',{exact:true}).waitFor();
    await page.evaluate(()=>window.mountAssistantFixture());
    await page.getByRole('region',{name:'目标清单',exact:true}).waitFor();
    if(screenshots)await page.screenshot({path:join(screenshots,'restored-goals.png')});
    for(const destination of [null,'schedules']){
      await page.evaluate(()=>window.unmountAssistantFixture());
      await page.evaluate(id=>window.leaveAssistant(id),destination);
      await page.evaluate(()=>window.mountAssistantFixture());
      await page.getByText('Harness 原生会话',{exact:true}).waitFor();
      assert.equal(await page.locator('.ba-root').count(),0);
      await page.evaluate(()=>window.chooseAssistantTab('goals'));
      await page.getByRole('region',{name:'目标清单',exact:true}).waitFor();
    }
    await page.evaluate(()=>window.leaveAssistant(null));
    await page.evaluate(()=>{window.unmountAssistantFixture();window.mountAssistantFixture();});
    await page.getByText('Harness 原生会话',{exact:true}).waitFor();
    await page.evaluate(()=>window.unmountAssistantFixture());
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
