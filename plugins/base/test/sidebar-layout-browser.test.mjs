import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { shellUi } from '../scripts/shell-ui.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const require = createRequire(new URL('../../../deepseek-harness/apps/web/package.json', import.meta.url));
const { chromium } = require('playwright');
const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH || [chromium.executablePath(), 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);

test('sidebar keeps the activity rail and both list headings visible across layouts and states', { skip: !executablePath }, async () => {
  const result = await build({ stdin: { resolveDir: root, loader: 'jsx', contents: `
    import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
    import {SidebarRoot} from './deepseek-harness/packages/client/ui-sidebar/src/client/SidebarRoot.tsx';
    import css from './plugins/base/client/style.css';
    import {UIIcon} from './plugins/base/client/iconsax.jsx';
    function App(){const [mode,setMode]=useState('data'),[collapsed,setCollapsed]=useState(false),[drawer,setDrawer]=useState(false),[active,setActive]=useState(null);
      window.scenario=(mode,collapsed,drawer)=>{setMode(mode);setCollapsed(collapsed);setDrawer(drawer)};
      const panels=[{id:'plugins',label:'工具'},{id:'schedules',label:'定时任务'}];
      return <><style>{css}</style><div style={{width:collapsed&&!drawer?56:300,height:'100vh'}}><SidebarRoot collapsed={collapsed} drawer={drawer} width={300}
        toggleSidebar={()=>setCollapsed(!collapsed)} startSession={()=>{}} setPinned={()=>{}} trackEntryClick={()=>{}} selectPanel={setActive}
        usePanels={select=>select(panels)} useEntryPins={select=>select([])} useEntryActions={select=>select(false)} useRemoteAccess={()=>true}
        useShortcuts={select=>select([])} usePanelInfo={select=>select({activePanelId:active})} t={key=>key}
        renderSlot={(name,props={},options={})=>name==='sidebar.panellist'?<UIIcon name={options.only} size={props.size} selected={props.active}/>:name==='sidebar.workspaces'?
          <section className={'cmd-projects cmd-sidebar-layout '+(props.wide?'':'cmd-narrow')}>
            <div className='cmd-sidebar-rail'><div className='cmd-sidebar-navigation'>{props.panelNavigation}</div></div>
            {props.wide&&<div className='cmd-sidebar-decks'><header className='cmd-sidebar-header'><button className='cmd-search-toggle'>搜索对话</button><button className='cmd-new-chat' aria-label='新对话'><UIIcon name='edit' size={16}/></button></header>
              <div className='cmd-sidebar-deck'><div className='cmd-sidebar-content' data-recent-open='true'>
                <div className='cmd-sidebar-scope'><div className='cmd-resource-scope'><button aria-label='显示范围' aria-haspopup='menu'><UIIcon name='filter' size={16}/><span className='cmd-resource-scope-label'>当前设备</span></button></div></div>
                <div className='cmd-section-title'><button>项目</button></div><div id='cmd-project-section' className='cmd-section-body'>{mode==='data'?Array.from({length:60},(_,i)=><p key={i}>项目 {i+1}</p>):null}</div>
                <div className='cmd-section-title cmd-recent-title'><button>最近</button></div><div id='cmd-recent-section' className='cmd-section-body'>{mode==='data'?Array.from({length:60},(_,i)=><p key={i}>会话 {i+1}</p>):<p role={mode==='error'?'alert':'status'}>{mode==='loading'?'正在加载':mode==='error'?'连接失败，请重试':'暂无对话'}</p>}</div>
              </div></div></div>}
          </section>:
          name==='sidebar.settings'?<button aria-label='设置'>设置</button>:null}/></div></>;
    }createRoot(document.getElementById('app')).render(<App/>);
  ` }, bundle: true, write: false, format: 'iife', jsx: 'automatic', outdir: join(root, 'artifacts/unused-sidebar-layout'),
    alias: { react: dirname(require.resolve('react/package.json')), 'react-dom': dirname(require.resolve('react-dom/package.json')) },
    nodePaths: [join(root, 'plugins/base/node_modules'), join(root, 'deepseek-harness/apps/web/node_modules')], loader: { '.css': 'text' },
    plugins: [{name:'host-primitives-fixture',setup(build){
      build.onResolve({filter:/^@deepseek-ai\/dsh-client-ui-primitives$/},()=>({path:'primitives',namespace:'fixture'}));
      build.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'jsx',resolveDir:root,contents:`import React from 'react';const Icon=()=> <svg width="16" height="16"/>;export const FishLogo=Icon,IconAppsAddOutlineRegular=Icon,IconNewChatOutlineMedium=Icon,IconNewChatOutlineRegular=Icon,IconPanelLeftOutlineRegular=Icon,IconPinFillRegular=Icon;export const Tooltip=({children})=>children,Menu=()=>null,ShortcutKeys=()=>null,Toast=()=>null;export const useModalLayer=()=>{},isBehindModal=()=>false,isDarwinDesktop=()=>false,focusWithoutRing=el=>el.focus(),writeClipboard=async()=>true;`}));
    }},shellUi()], define: { 'process.env.NODE_ENV':'"production"', 'process.env.DSH_CLIENT_VERSION':'undefined', 'process.env.DSH_CLIENT_COMMIT_HASH':'undefined', 'process.env.DSH_CLIENT_GIT_DIRTY':'undefined' },logLevel:'silent' });
  const browser=await chromium.launch({headless:true,executablePath});
  try{
    const page=await browser.newPage(),errors=[];page.setDefaultTimeout(5000);page.on('pageerror',error=>errors.push(error.message));
    await page.setContent('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;font-family:Arial,sans-serif;--dsw-specific-sidebar-fill:#f4f5f7;--dsw-alias-label-primary:#242424;--dsw-alias-label-secondary:#666;--dsw-alias-interactive-bg-hover:#e8eaf0}</style></head><body><div id="app"></div></body></html>');
    await page.addScriptTag({content:result.outputFiles.find(file => file.path.endsWith('.js')).text});
    for(const [width,collapsed,drawer] of [[1440,false,false],[1440,true,false],[390,false,true]]){
      await page.setViewportSize({width,height:900});
      for(const mode of ['loading','error','empty','data']){
        await page.evaluate(args=>window.scenario(...args),[mode,collapsed,drawer]);
        await page.locator(collapsed&&!drawer?'.cmd-projects.cmd-narrow':'.cmd-projects:not(.cmd-narrow)').waitFor();
        await page.getByRole('button',{name:'定时任务',exact:true}).waitFor().catch(async error=>{throw new Error(JSON.stringify({width,collapsed,mode,errors,body:await page.locator('body').innerText()}),{cause:error})});
        const geometry=await page.evaluate(()=>{
          const panels=document.querySelector('.cmd-sidebar-panels'),footer=document.querySelector('[class*="_footArea"]');
          const rect=selector=>document.querySelector(selector)?.getBoundingClientRect().toJSON();
          const rows=Array.from(panels.querySelectorAll('button'),button=>button.getBoundingClientRect().toJSON());
          const project=document.querySelector('#cmd-project-section'),recent=document.querySelector('#cmd-recent-section');
          if(project) project.scrollTop=200;
          return {footerBottom:footer.getBoundingClientRect().bottom,rows,header:rect('.cmd-sidebar-header'),recentTitle:rect('.cmd-recent-title'),recentList:rect('#cmd-recent-section'),projectScroll:project?.scrollTop,recentScroll:recent?.scrollTop,overflow:document.documentElement.scrollWidth>innerWidth};
        });
        assert(!geometry.overflow);assert(geometry.footerBottom<=901);
        assert(geometry.rows[0].bottom<=geometry.rows[1].top && geometry.rows[0].x===geometry.rows[1].x);
        for(const label of ['工具','定时任务'])assert.equal(await page.getByRole('button',{name:label,exact:true}).locator('.cmd-ui-icon svg').count(),2,'Panel entries must render their real Iconsax assets');
        if(!collapsed || drawer){
          assert(geometry.rows.every(row=>row.right<=geometry.header.left));
          assert(geometry.recentTitle.top>geometry.header.bottom&&geometry.recentList.height>32);
          if(mode==='data')assert(geometry.projectScroll>0&&geometry.recentScroll===0,'Scrolling projects leaves Recent in place');
          assert.equal(await page.locator('.cmd-resource-scope-label').innerText(),'当前设备');
        }else{
          assert.equal(geometry.header,undefined);
        }
        assert.equal(await page.getByRole('button',{name:'工作台',exact:true}).count(),0);
        if(!collapsed)await page.getByText(mode==='data'?'会话 1':mode==='loading'?'正在加载':mode==='error'?'连接失败，请重试':'暂无对话',{exact:true}).waitFor();
      }
      await page.getByRole('button',{name:'定时任务',exact:true}).click();
      assert.equal(await page.getByRole('button',{name:'定时任务',exact:true}).getAttribute('aria-current'),'page');
      if(process.env.BENCHGO_SIDEBAR_SCREENSHOTS){await mkdir(process.env.BENCHGO_SIDEBAR_SCREENSHOTS,{recursive:true});await page.screenshot({path:join(process.env.BENCHGO_SIDEBAR_SCREENSHOTS,`sidebar-${width}-${collapsed?'rail':drawer?'drawer':'wide'}.png`)});}
    }
    assert.deepEqual(errors,[]);
    const workbench=await readFile(new URL('../workbench/client/index.jsx',import.meta.url),'utf8');
    assert(!/name: 'sidebar\.panellist', id: PANEL/.test(workbench));
  }finally{await browser.close();}
});
