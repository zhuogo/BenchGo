import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { sharedUiStyles } from '../../base/scripts/shared-ui.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const webRequire = createRequire(new URL('../../../deepseek-harness/apps/web/package.json', import.meta.url));
const { chromium } = webRequire('playwright');
const { build } = createRequire(new URL('../../base/package.json', import.meta.url))('esbuild');
const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH || [chromium.executablePath(), 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);

async function fixture() {
  const result = await build({
    stdin: { resolveDir: root, loader: 'jsx', contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {Tasks} from './plugins/superagent/client/tasks.jsx';
      import {configureAssistantActivity} from './plugins/superagent/client/use-activity.jsx';
      import {createTaskManagement} from './plugins/superagent/src/task-management.mjs';
      import css from './plugins/superagent/client/style.css';
      import hostCss from './plugins/base/client/style.css';
      const root=createRoot(document.getElementById('root'));let serial=0;
      window.renderScenario=(state='data')=>{
        window.calls=[];window.control={state};
        const sample=(id,title,status,extra={})=>({id,title,target:title+'：按要求完成并提供证据',status,instructionRevision:1,resultVersion:0,
          createdAt:'2026-11-07T08:00:00Z',updatedAt:'2026-11-07T08:05:00Z',taskCanOrganize:false,
          executionSession:{available:false,sessionId:'session-'+id,taskId:id},...extra});
        const metadata=new Map(), manifests=new Map(), receipts=new Map(), archiveSet=new Set(['archived']);
        const tasks=createTaskManagement({database:{meta:key=>metadata.get(key),transaction:fn=>fn()},
          orchestration:{archivePointers:ids=>new Map(ids.filter(id=>archiveSet.has(id))
            .map(id=>[id,{receiptId:'receipt-'+id,createdAt:'2026-11-10T08:00:00Z'}]))}});
        const rows=[sample('queued','准备周报','waiting',{updatedAt:'2026-11-01T08:00:00Z'}),sample('running','运行兼容测试','running',{updatedAt:'2026-11-09T08:00:00Z',assignments:[{state:'claimed'}],executionSession:{available:true,sessionId:'real-execution',taskId:'running'}}),
          sample('paused','确认发布范围','waiting',{executionControl:{paused:true},updatedAt:'2026-11-08T08:00:00Z',mandate:{source:{sessionId:'local-original-session'}}}),sample('stopped','已停止验证','waiting',{executionControl:{stopped:true},updatedAt:null,taskCanOrganize:true}),
          sample('done','交付设计稿','completed',{updatedAt:null,taskCanOrganize:true,resultVersion:1,results:[{version:1,summary:'保留原始成果与审计证据',evidenceRefs:[]}]})];
        if(state==='cleanup')rows.push(sample('stopped-two','另一项已停止任务','waiting',{executionControl:{stopped:true},taskCanOrganize:true}));
        else rows.push(sample('archived','已归档设计稿','completed',{archived:true,resultVersion:1,results:[{version:1,summary:'保留归档成果'}]}));
        if(state==='long')rows.push(...Array.from({length:35},(_,index)=>sample('extra-'+index,'历史工作 '+index,'running',{updatedAt:'2026-11-02T08:00:00Z'})));
        if(state==='uncertain')Object.assign(rows[1],{assignments:[{state:'uncertain'}]});
        if(state==='blocked')Object.assign(rows[1],{status:'waiting',assignments:[{state:'blocked'}]});
        const api=async(action,input)=>{
          window.calls.push([action,input]);
          if(window.control.state==='loading')return new Promise(()=>{});
          if(window.control.state==='error')throw Error('连接暂不可用');
          if(action==='taskPause'&&window.control.pauseError)throw Error('暂停未落账');
          if(action==='groupTasks')return {hosts:state==='group'?[{id:'windows',name:'Windows',tasks:[{id:'same-task',title:'设备组文件搜索',status:'waiting'}]}]:[]};
          if(action==='groupTaskDetail')return {task:sample('same-task','设备组文件搜索','waiting',{target:window.control.change?.target||'读取工单的原始要求',instructionRevision:window.control.change?2:1,mandate:{source:{sessionId:'original-session'}}})};
          if(action==='groupTaskConversation')return {taskId:input.taskId,events:[{seq:1,role:'user',text:'原对话里的用户消息'}]};
          if(action==='sessionHistory')return {sessionId:input.sessionId,events:[{seq:1,role:'user',text:'本机原对话里的用户消息'}]};
          if(action==='groupTaskControl'&&input.command==='change'){window.control.change=input.change;return {queued:true};}
          if(action==='tasks'){for(const row of rows)row.archived=archiveSet.has(row.id);return {tasks:window.control.state==='empty'?[]:tasks.project('task',rows).filter(row=>input.taskId?row.id===input.taskId:row.archived===input.archived)};}
          if(action==='taskCleanupPreview'||action==='taskCleanupRestorePreview'){
            if(window.control.cleanupLoading)return new Promise(()=>{});
            if(window.control.cleanupPreviewError)throw Error('归档清单暂未读取');
            const restore=action==='taskCleanupRestorePreview',items=[],excluded=[];
            for(const id of input.taskIds){
              const row=tasks.project('task',rows.filter(row=>row.id===id))[0];
              if(!row||window.control.cleanupEmpty||(restore?!row.archived:!!row.archived)||(!restore&&!row.id)){
                excluded.push({id,title:row?.title,reason:'当前状态不可归档或恢复'});continue;
              }
              items.push({id,title:row.title,status:row.status,metaVersion:row.taskMeta.version});
            }
            const preview={previewId:'preview-'+manifests.size,manifestHash:'manifest-'+manifests.size,items,excluded};
            manifests.set(preview.previewId,{...preview,restore});return preview;
          }
          if(action==='taskCleanupCommit'||action==='taskCleanupRestore'){
            if(window.control.cleanupCommitError)throw Error('任务状态已变化，请重新核对清单');
            const preview=manifests.get(input.previewId);
            if(!preview||input.manifestHash!==preview.manifestHash||input.selectedTaskIds.some(id=>!preview.items.some(item=>item.id===id)))throw Error('清单不匹配');
            for(const id of input.selectedTaskIds){
              const item=preview.items.find(item=>item.id===id),row=tasks.project('task',rows.filter(row=>row.id===id))[0];
              if(item.metaVersion!==row.taskMeta.version||item.status!==row.status)throw Error('任务状态已变化，请重新核对清单');
            }
            const receipt=receipts.get(input.requestId)||{receiptId:'receipt-'+input.requestId,items:input.selectedTaskIds.map(id=>({id}))};
            for(const item of receipt.items){
              if(item.outcome==='succeeded')continue;
              if(window.control.cleanupPartialId===item.id){item.outcome='failed';item.reason='归档服务暂时不可用';continue;}
              const id=item.id;
              if(preview.restore)archiveSet.delete(id);else archiveSet.add(id);
              rows.find(row=>row.id===id).archived=archiveSet.has(id);
              item.outcome='succeeded';delete item.reason;
              sink.update({type:'changes',cursor:++cursor,entries:[{seq:cursor,taskId:id,kind:preview.restore?'taskCleanupRestore':'taskCleanup'}]});
            }
            receipt.status=receipt.items.every(item=>item.outcome==='succeeded')?'completed':'partial';
            receipts.set(input.requestId,receipt);
            return structuredClone(receipt);
          }
          if(action==='taskArchiveInfo')return {worker:{taskId:input.taskId,title:rows.find(row=>row.id===input.taskId)?.title||'',
            sessionId:'session-'+input.taskId,runId:'run-'+input.taskId,assignmentId:'assignment-'+input.taskId,fence:1,
            instructionRevision:1,active:false}};
          if(action==='archiveWorkerTask'){
            archiveSet.add(input.taskId);
            rows.find(row=>row.id===input.taskId).archived=true;
            sink.update({type:'changes',cursor:++cursor,entries:[{seq:cursor,taskId:input.taskId,kind:'archiveWorkerTask'}]});
            return {archived:true};
          }
          if(action==='goalList')return {goals:[]};
          if(action==='state')return {config:{revision:1}};
          return {queued:true};
        };
        let sink, cursor=0;
        configureAssistantActivity(api,{connect(value){
          sink=value;
          const snapshot=()=>{
            if(window.control.state==='loading')return;
            if(window.control.state==='error'){sink.failed(Error('连接暂不可用'));return;}
            sink.replace({cursor,tasks:window.control.state==='empty'?[]:tasks.project('task',rows)});
          };
          return {start(){queueMicrotask(snapshot);},restart:snapshot,dispose(){}};
        }});
        window.taskFacts=()=>tasks.project('task',rows);
        window.updateTask=(id,patch)=>{Object.assign(rows.find(row=>row.id===id),patch);sink.update({type:'changes',cursor:++cursor,entries:[{seq:cursor,taskId:id,kind:'execution'}]});};
        root.render(<div className='ba-root' key={++serial}><style>{hostCss}{css}</style><main className='ba-studio-body' style={{padding:24,width:'100%',height:'100vh',overflow:'auto',boxSizing:'border-box'}}>
          <Tasks api={api} requestedTask={state==='archived-detail'?{taskId:'archived'}:undefined} onSchedule={()=>window.calls.push(['openSchedule'])} onOpenExecution={async value=>{window.calls.push(['openExecution',value]);if(window.control.openError)throw Error('原会话尚未连接');}}/>
        </main></div>);
      };
    ` },
    bundle: true, write: false, outdir: join(root, 'artifacts', 'unused-task-board-test'), format: 'iife', jsx: 'automatic',
    nodePaths: [join(root, 'plugins/base/node_modules'), join(root, 'deepseek-harness/apps/web/node_modules')],
    alias: { react: dirname(webRequire.resolve('react/package.json')), 'react-dom': dirname(webRequire.resolve('react-dom/package.json')),
      '@deepseek-ai/dsh-client-ui-primitives': join(root, 'deepseek-harness/packages/client/ui-primitives/src/client/index.ts'),
      '@deepseek-ai/dsh-client-ui-primitives/client': join(root, 'deepseek-harness/packages/client/ui-primitives/src/client/index.ts') },
    loader: { '.css': 'text', '.module.css': 'local-css', '.svg': 'text', '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl' },
    plugins: [sharedUiStyles()], define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'silent',
  });
  const css = result.outputFiles.filter(file => file.path.endsWith('.css')).map(file => file.text).join('\n');
  const js = result.outputFiles.find(file => file.path.endsWith('.js')).text.replaceAll('</script', '<\\/script');
  const theme = (await Promise.all(['base.css', 'design-platform.css', 'focus.css'].map(name => readFile(join(root, 'deepseek-harness/packages/client/ui-theme/src/styles', name), 'utf8')))).join('\n');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>${theme}body{margin:0;font-family:Arial,sans-serif;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}${css}</style></head><body><div id="root"></div><script>${js}</script></body></html>`;
}

test('task board renders resource states with three business states, filters, retains details and routes real controls on desktop and phone', { skip: !executablePath && 'Chromium/Edge is required' }, async () => {
  const html = await fixture(), browser = await chromium.launch({ headless: true, executablePath });
  const screenshots = process.env.BENCHGO_TASK_SCREENSHOTS;
  if (screenshots) await mkdir(screenshots, { recursive: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(5000);
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => route.request().url() === 'http://localhost/' ? route.fulfill({ contentType: 'text/html', body: html }) : route.abort());
    await page.goto('http://localhost/');
    const render = state => page.evaluate(state => window.renderScenario(state), state);
    const shot = async name => { if (screenshots) await page.screenshot({ path: join(screenshots, name + '.png'), fullPage: true }); };
    for (const [state, title] of [['loading', '正在读取任务'], ['error', '任务暂时无法读取'], ['empty', '暂无任务']]) {
      await render(state); await page.getByText(title, { exact: true }).waitFor(); await shot(state);
      assert.equal(await page.locator('.ba-task-count').count(), 0, 'the toolbar uses an archive action instead of visible totals');
      const archive = page.locator('.ba-task-view-controls').getByRole('button', { name: '归档任务', exact: true });
      assert(await archive.isDisabled(), 'unloaded or empty records cannot be archived');
      await page.locator('.ba-task-archive-action').hover();
      await page.getByRole('tooltip').getByText(state === 'empty' ? '暂无可归档任务' : '正在同步可归档任务', { exact: true }).waitFor();
      await page.getByRole('searchbox', { name: '搜索任务' }).hover();
      assert(await page.getByRole('tab', { name: '已归档', exact: true }).isVisible(), 'archive navigation remains reachable in every resource state');
    }
    await page.getByRole('tab', { name: '已归档', exact: true }).click();
    await page.getByText('暂无归档任务', { exact: true }).waitFor();
    await page.getByRole('button', { name: '查看当前任务', exact: true }).click();
    await page.getByText('暂无任务', { exact: true }).waitFor();
    await render('group');
    await page.getByRole('button', { name: /设备组文件搜索/ }).click();
    await page.getByText('读取工单的原始要求', { exact: true }).waitFor();
    assert.deepEqual((await page.evaluate(() => window.calls)).find(([action]) => action === 'groupTaskDetail'),
      ['groupTaskDetail', { hostId: 'windows', taskId: 'same-task' }]);
    await page.getByRole('button', { name: '原对话', exact: true }).click();
    await page.getByText('原对话里的用户消息', { exact: true }).waitFor();
    await page.getByRole('button', { name: '返回原工单', exact: true }).click();
    await page.getByRole('button', { name: '修改工单要求', exact: true }).click();
    await page.getByRole('textbox', { name: '任务要求', exact: true }).fill('只读取 src 目录');
    await page.getByRole('textbox', { name: '变更原因', exact: true }).fill('缩小搜索范围');
    await page.getByRole('button', { name: '保存并排队', exact: true }).click();
    await page.getByText('只读取 src 目录', { exact: true }).waitFor();
    const groupChange = (await page.evaluate(() => window.calls)).find(([action]) => action === 'groupTaskControl')[1];
    assert.equal(groupChange.hostId, 'windows');
    assert.equal(groupChange.taskId, 'same-task');
    assert.equal(groupChange.command, 'change');
    assert.equal(groupChange.change.expectedInstructionRevision, 1);
    assert.equal(groupChange.change.target, '只读取 src 目录');
    await render('data');
    const list = page.locator('.ba-task-list > .ba-task-list-row');
    await list.first().waitFor();
    await page.getByRole('button', { name: /确认发布范围/ }).click();
    await page.getByRole('button', { name: '原对话', exact: true }).click();
    await page.getByText('本机原对话里的用户消息', { exact: true }).waitFor();
    assert.deepEqual((await page.evaluate(() => window.calls)).find(([action]) => action === 'sessionHistory'),
      ['sessionHistory', { sessionId: 'local-original-session' }]);
    await page.getByRole('button', { name: '返回原工单', exact: true }).click();
    await page.getByRole('button', { name: '返回列表', exact: true }).click();
    const archive = page.locator('.ba-task-view-controls').getByRole('button', { name: '归档任务', exact: true });
    await archive.hover();
    await page.getByRole('tooltip').getByText('归档任务 · 5 项可归档', { exact: true }).waitFor();
    await page.getByRole('searchbox', { name: '搜索任务' }).hover();
    assert.deepEqual(await list.locator('.ba-task-open > strong').allTextContents(), ['运行兼容测试', '确认发布范围', '已停止验证', '准备周报', '交付设计稿']);
    assert(!(await page.evaluate(() => window.calls)).some(([name]) => name === 'tasks'), 'healthy opening uses the execution-facts snapshot directly');
    await page.getByRole('tab', { name: '已归档', exact: true }).click();
    await page.getByRole('button', { name: /已归档设计稿.*完成/ }).waitFor();
    assert.equal(await list.count(), 1);
    await page.getByRole('button', { name: /已归档设计稿.*完成/ }).click();
    await page.getByRole('region', { name: '任务详情', exact: true }).waitFor();
    await page.getByRole('tab', { name: '执行结果', exact: true }).click();
    assert(await page.getByRole('region', { name: '任务详情', exact: true }).getByText('保留归档成果', { exact: true }).isVisible());
    assert.equal(await page.getByRole('region', { name: '任务详情', exact: true }).getByRole('button', { name: '继续任务', exact: true }).count(), 0);
    await shot('archive-desktop');
    await page.keyboard.press('Escape');
    assert(!(await page.evaluate(() => window.calls)).some(([name]) => ['taskResume', 'taskStop', 'taskChange'].includes(name)), 'browsing archives must not change or rerun the original task');
    await page.getByRole('tab', { name: '当前任务', exact: true }).click();
    await list.first().waitFor();
    await page.getByRole('tab', { name: '看板', exact: true }).click();
    const board = page.getByLabel('任务看板', { exact: true }); await board.waitFor();
    const panelId = await page.getByRole('tab', { name: '看板', exact: true }).getAttribute('aria-controls');
    assert.equal(await page.locator('[role=tabpanel]').getAttribute('id'), panelId);
    assert.equal(await page.locator('[role=tabpanel]').getAttribute('aria-labelledby'), await page.getByRole('tab', { name: '看板', exact: true }).getAttribute('id'));
    assert.equal(await board.locator('.ba-task-lane').count(), 3);
    for (const [title,count] of [['进行',1],['等待',3],['完成',1]]) assert.equal(await board.getByRole('region', { name: `${title}，${count} 项`, exact: true }).count(), 1);
    await shot('board-desktop');
    await page.getByRole('button', { name: '定时任务', exact: true }).click();
    assert((await page.evaluate(() => window.calls)).some(([name]) => name === 'openSchedule'));
    await page.getByRole('searchbox', { name: '搜索任务' }).fill('兼容');
    assert.equal(await board.locator('.ba-task-list-row').count(), 1);
    await page.getByRole('searchbox', { name: '搜索任务' }).fill('不存在');
    await page.getByText('没有匹配的任务', { exact: true }).waitFor();
    await page.getByRole('button', { name: '清除搜索', exact: true }).first().click();
    assert(await page.getByRole('searchbox', { name: '搜索任务' }).evaluate(node => node === document.activeElement), 'inline clear restores search focus');
    await page.getByRole('searchbox', { name: '搜索任务' }).fill('兼容');
    await page.getByRole('searchbox', { name: '搜索任务' }).press('Escape');
    assert.equal(await page.getByRole('searchbox', { name: '搜索任务' }).inputValue(), '');
    await board.getByRole('region', { name: '等待，3 项', exact: true }).getByRole('button', { name: '继续任务', exact: true }).click();
    assert((await page.evaluate(() => window.calls)).some(([name, input]) => name === 'taskResume' && input.taskId === 'paused'));
    await board.getByRole('button', { name: /确认发布范围.*等待/ }).click();
    await page.getByRole('region', { name: '任务详情', exact: true }).waitFor();
    const requirements=page.getByRole('region', { name: '任务详情', exact: true }).getByRole('tab', { name: '任务要求', exact: true });
    assert.equal(await requirements.getAttribute('aria-selected'),'false');
    await requirements.click();
    assert(await page.getByRole('region', { name: '任务详情', exact: true }).getByText('确认发布范围：按要求完成并提供证据', { exact: true }).isVisible());
    assert.equal(await page.getByRole('region', { name: '任务详情', exact: true }).getByRole('button', { name: '任务要求', exact: true }).count(), 0, 'requirements are directly visible in their own tab');
    await page.getByRole('region', { name: '任务详情', exact: true }).getByRole('tab', { name: '执行结果', exact: true }).click();
    await page.getByRole('tabpanel', { name: '执行结果', exact: true }).getByText('尚无结果', { exact: true }).waitFor();
    assert(await page.getByRole('tabpanel', { name: '执行结果', exact: true }).getByText('执行结果保存后会显示在这里。', { exact: true }).isVisible(), 'the result tab is reachable before the first result');
    assert.equal(await page.getByRole('button', { name: '查看执行会话', exact: true }).count(), 0);
    await page.keyboard.press('Escape');
    await board.getByRole('button', { name: /运行兼容测试.*进行/ }).click();
    await page.getByRole('region', { name: '任务详情', exact: true }).waitFor();
    assert(await page.getByRole('button', { name: '修订要求', exact: true }).isEnabled(), 'ordinary follow-up must remain available while Worker runs');
    await page.evaluate(() => window.control.openError = true);
    await page.getByRole('button', { name: '查看执行会话', exact: true }).click();
    await page.getByRole('region', { name: '任务详情', exact: true }).getByRole('alert').getByText(/执行会话暂时无法打开/).waitFor();
    await page.evaluate(() => window.control.openError = false);
    await page.getByRole('button', { name: '查看执行会话', exact: true }).click();
    assert((await page.evaluate(() => window.calls)).some(([name, value]) => name === 'openExecution' && value.sessionId === 'real-execution'));
    await page.keyboard.press('Escape');
    await page.getByRole('tab', { name: '列表', exact: true }).click();
    assert.equal(await page.locator('.ba-task-list > .ba-task-list-row').count(), 5);
    await page.getByRole('button', { name: '重命名', exact: true }).first().click();
    await page.getByRole('textbox', { name: '任务名称', exact: true }).fill('保留名称草稿');
    assert(await page.getByRole('tab', { name: '看板', exact: true }).isDisabled());
    assert(await page.getByRole('searchbox', { name: '搜索任务' }).isDisabled());
    await page.getByRole('button', { name: '取消重命名', exact: true }).click();
    await page.getByRole('tab', { name: '看板', exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await shot('board-mobile');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'phone layout must not overflow horizontally');
    assert.equal(await board.locator('.ba-task-lane').count(), 3);
    await page.getByRole('tab', { name: '已归档', exact: true }).click();
    await board.getByRole('button', { name: /已归档设计稿.*完成/ }).waitFor();
    await shot('archive-mobile');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'archive tabs must fit narrow screens');
    await page.evaluate(() => document.body.setAttribute('data-ds-dark-theme', ''));
    await shot('archive-mobile-dark');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'archive tabs must fit dark-theme narrow screens');
    await render('archived-detail');
    await page.getByRole('region', { name: '任务详情', exact: true }).waitFor();
    assert((await page.evaluate(() => window.calls)).some(([name, input]) => name === 'tasks' && input.taskId === 'archived'), 'archived deep links retrieve the same task independently from active paging');
    for(const state of ['uncertain']) {
      await render(state);
      const row=page.locator('.ba-task-list > .ba-task-list-row').filter({has:page.getByText('运行兼容测试',{exact:true})});
      await row.waitFor();
      assert.equal(await row.getByRole('button',{name:/暂停任务|停止任务/}).count(),0);
      await row.getByRole('button',{name:/运行兼容测试/}).click();
      const dialog=page.getByRole('region', { name: '任务详情', exact: true }); await dialog.waitFor();
      assert.equal(await dialog.getByRole('button',{name:/暂停任务|停止任务/}).count(),0);
      assert.equal((await page.evaluate(()=>window.calls)).some(([action])=>['taskPause','taskStop'].includes(action)),false);
      await shot('uncertain-mobile');
    }
    await render('blocked');
    const blocked = page.locator('.ba-task-list > .ba-task-list-row').filter({has:page.getByText('运行兼容测试',{exact:true})});
    await blocked.waitFor();
    assert.equal(await blocked.getByRole('button',{name:'暂停任务',exact:true}).count(), 0, 'blocked execution is waiting and cannot be paused again');
    await blocked.getByRole('button',{name:/运行兼容测试.*等待/}).click();
    await page.getByRole('region', { name: '任务详情', exact: true }).getByRole('button',{name:'调整要求',exact:true}).waitFor();
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('incremental task details keep list nodes, filters, scroll and focus without healthy polling', { skip: !executablePath && 'Chromium/Edge is required' }, async () => {
  const html = await fixture(), browser = await chromium.launch({ headless: true, executablePath });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(5000);
    await page.setContent(html);
    await page.evaluate(() => window.renderScenario('long'));
    const search = page.getByRole('searchbox', { name: '搜索任务' });
    await search.fill('历史工作');
    const row = page.locator('.ba-task-list-row').filter({ has: page.getByText('历史工作 20', { exact: true }) });
    const button = row.locator('.ba-task-open'), handle = await row.elementHandle();
    await button.scrollIntoViewIfNeeded();
    await button.focus();
    const scrollTop = await page.locator('.ba-studio-body').evaluate(node => node.scrollTop);
    assert(scrollTop > 0, 'exercise a scrolled list');
    await button.click();
    const detail = page.getByRole('region', { name: '任务详情', exact: true });
    await detail.waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0, 'task details stay in the original container');
    assert(await detail.evaluate(node => !!node.closest('.ba-tasks')));
    assert(await handle.evaluate(node => node.isConnected), 'the hidden list is retained');
    await page.evaluate(() => window.updateTask('extra-20', { execution: {
      instructionRevision: 1, phase: 'executing', updatedAt: '2026-11-09T09:00:00Z',
      worker: { id: 'main', status: 'running', activity: '正在整理验证证据' },
      children: [{ id: 'child', status: 'completed', activity: '已返回检查结果' }],
      childCounts: { total: 1, completed: 1 },
    } }));
    await detail.getByText('正在整理验证证据', { exact: true }).waitFor();
    await detail.locator('[data-worker-id="child"][data-worker-status="completed"]').waitFor();
    const timeline = await detail.getByRole('list', { name: '执行时间线', exact: true }).elementHandle();
    const requirements = detail.getByRole('tab', { name: '任务要求', exact: true });
    assert.equal(await detail.getByRole('tab', { name: '执行记录', exact: true }).getAttribute('aria-selected'), 'true', 'task opens on the execution ledger');
    await requirements.click();
    await page.evaluate(() => window.updateTask('extra-20', { execution: {
      instructionRevision: 1, phase: 'executing', updatedAt: '2026-11-09T09:00:01Z',
      worker: { id: 'main', status: 'running', activity: '正在核对最终证据' },
      children: [{ id: 'child', status: 'completed', activity: '已返回检查结果' }],
      childCounts: { total: 1, completed: 1 },
    } }));
    await detail.getByText('正在核对最终证据', { exact: true }).waitFor({ state: 'attached' });
    assert.equal(await requirements.getAttribute('aria-selected'), 'true', 'incremental reads preserve the selected tab');
    await detail.getByRole('tab', { name: '执行记录', exact: true }).click();
    await detail.getByText('正在核对最终证据', { exact: true }).waitFor();
    assert(await timeline.evaluate(node => node.isConnected), 'tab switches retain the live execution ledger DOM');
    assert(await handle.evaluate(node => node.isConnected), 'incremental facts do not replace the retained row DOM');
    await page.waitForTimeout(3200);
    assert.deepEqual(await page.evaluate(() => window.calls.filter(([name]) => name === 'tasks').map(([, input]) => input)), [{ taskId: 'extra-20' }, { taskId: 'extra-20' }], 'healthy updates only fetch the touched task, with no three-second full refresh');
    await detail.getByRole('button', { name: '修订要求', exact: true }).click();
    assert.equal(await requirements.getAttribute('aria-selected'), 'true', 'revision opens the requirements tab');
    const target = detail.getByRole('textbox', { name: '任务要求', exact: true });
    await target.fill('保留跨页签的要求草稿');
    await detail.getByRole('textbox', { name: '变更原因', exact: true }).fill('补充验证范围');
    const targetNode = await target.elementHandle();
    await detail.getByRole('tab', { name: '执行记录', exact: true }).click();
    await detail.getByText('正在核对最终证据', { exact: true }).waitFor();
    assert(await targetNode.evaluate(node => node.isConnected), 'revision form remains mounted while another tab is visible');
    await requirements.click();
    assert.equal(await target.inputValue(), '保留跨页签的要求草稿');
    assert.equal(await detail.getByRole('textbox', { name: '变更原因', exact: true }).inputValue(), '补充验证范围');
    await detail.getByRole('button', { name: '取消', exact: true }).click();
    await detail.getByRole('button', { name: '返回列表', exact: true }).click();
    await detail.waitFor({ state: 'hidden' });
    assert.equal(await search.inputValue(), '历史工作');
    assert(await button.evaluate(node => node === document.activeElement), 'return restores the original opener: '+await page.evaluate(()=>document.activeElement?.outerHTML));
    assert.equal(await page.locator('.ba-studio-body').evaluate(node => node.scrollTop), scrollTop, 'return restores the original scroll position');
    assert.equal(await page.getByRole('tab', { name: '列表', exact: true }).getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('.ba-task-list-row').count(), 35, 'the search and full ledger remain intact');
  } finally { await browser.close(); }
});

test('cleanup previews a subset before archiving, retains conflicts and restores presentation without execution', { skip: !executablePath && 'Chromium/Edge is required' }, async () => {
  const html = await fixture(), browser = await chromium.launch({ headless: true, executablePath });
  const screenshots = process.env.BENCHGO_TASK_SCREENSHOTS;
  if (screenshots) await mkdir(screenshots, { recursive: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(7000);
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => route.request().url() === 'http://localhost/' ? route.fulfill({ contentType: 'text/html', body: html }) : route.abort());
    await page.goto('http://localhost/');
    const render = async () => { await page.evaluate(() => window.renderScenario('cleanup')); await page.getByText('另一项已停止任务', { exact: true }).waitFor(); };
    const shot = async name => { if (screenshots) await page.screenshot({ path: join(screenshots, name + '.png'), fullPage: true }); };
    const detail = page.getByRole('region', { name: '任务详情', exact: true });
    const mutations = () => page.evaluate(() => window.calls.filter(([action]) => ['taskCleanupCommit', 'taskCleanupRestore', 'taskResume', 'taskUpdate'].includes(action)));
    await render();
    const original = await page.evaluate(() => window.taskFacts().map(({ id, status, instructionRevision, results }) => ({ id, status, instructionRevision, results })));
    await page.getByRole('button', { name: '归档任务', exact: true }).click();
    await detail.getByRole('region', { name: '归档清单', exact: true }).waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await detail.getByRole('checkbox').count(), 6, 'every unarchived Task with an execution session enters the manifest');
    assert.deepEqual(await mutations(), [], 'opening a preview never changes a task');
    // Narrow to a single exact Task so the confirmed subset is unambiguous.
    for (const label of [/准备周报/, /运行兼容测试/, /确认发布范围/, /另一项已停止任务/, /交付设计稿/])
      await detail.getByRole('checkbox', { name: label }).uncheck();
    await detail.getByRole('button', { name: '确认归档 1 项', exact: true }).waitFor();
    await shot('cleanup-data');
    await page.setViewportSize({ width: 390, height: 844 });
    await shot('cleanup-mobile');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.evaluate(() => document.body.setAttribute('data-ds-dark-theme', ''));
    await shot('cleanup-mobile-dark');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.evaluate(() => window.control.cleanupCommitError = true);
    await detail.getByRole('button', { name: '确认归档 1 项', exact: true }).click();
    await detail.getByText('任务状态已变化，请重新核对清单', { exact: true }).waitFor();
    assert.equal(await detail.getByRole('checkbox', { name: /另一项已停止任务/ }).isChecked(), false, 'failed confirmation retains the chosen subset');
    assert.equal(await page.evaluate(() => window.taskFacts().filter(row => row.cleanup).length), 0, 'conflicts do not pretend to archive rows');
    await shot('cleanup-conflict');
    await detail.getByRole('button', { name: '确认归档 1 项', exact: true }).click();
    await detail.getByText('任务状态已变化，请重新核对清单', { exact: true }).waitFor();
    const retries = (await mutations()).filter(([name]) => name === 'taskCleanupCommit');
    assert.equal(retries[0][1].requestId, retries[1][1].requestId, 'retrying the same approved subset retains its idempotency key');
    await page.evaluate(() => window.control.cleanupPreviewError = true);
    await detail.getByRole('button', { name: '重新核对清单', exact: true }).click();
    await detail.getByText('归档清单暂未读取', { exact: true }).waitFor();
    assert(await detail.getByRole('button', { name: '确认归档 1 项', exact: true }).isDisabled(), 'failed revalidation cannot submit the previous manifest');
    await page.evaluate(() => window.control.cleanupPreviewError = false);
    await page.evaluate(() => window.control.cleanupCommitError = false);
    await detail.getByRole('button', { name: '重新核对清单', exact: true }).click();
    await detail.getByRole('button', { name: '确认归档 6 项', exact: true }).waitFor();
    for (const label of [/准备周报/, /运行兼容测试/, /确认发布范围/, /另一项已停止任务/, /交付设计稿/])
      await detail.getByRole('checkbox', { name: label }).uncheck();
    await detail.getByRole('button', { name: '确认归档 1 项', exact: true }).click();
    await detail.waitFor({ state: 'hidden' });
    assert.equal(await page.getByText('已停止验证', { exact: true }).count(), 0);
    assert(await page.getByText('另一项已停止任务', { exact: true }).isVisible());
    const committed = (await mutations()).filter(([name]) => name === 'taskCleanupCommit').at(-1)[1];
    assert.deepEqual(committed.selectedTaskIds, ['stopped']);
    assert(committed.previewId && committed.manifestHash && committed.requestId);
    await page.getByRole('tab', { name: '已归档', exact: true }).click();
    const archived = page.locator('.ba-task-list-row').filter({ has: page.getByText('已停止验证', { exact: true }) });
    await archived.waitFor();
    assert(await archived.getByText(/归档整理于/).isVisible());
    await archived.getByRole('button', { name: /已停止验证.*已停止/ }).click();
    await detail.getByRole('region', { name: '归档记录', exact: true }).waitFor();
    await detail.getByRole('button', { name: '恢复展示', exact: true }).click();
    await detail.getByRole('region', { name: '恢复展示清单', exact: true }).waitFor();
    await detail.getByRole('button', { name: '确认恢复展示 1 项', exact: true }).click();
    await detail.waitFor({ state: 'hidden' });
    await page.getByRole('tab', { name: '当前任务', exact: true }).click();
    await page.getByText('已停止验证', { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.taskFacts().map(({ id, status, instructionRevision, results }) => ({ id, status, instructionRevision, results }))), original);
    assert.equal((await mutations()).some(([name]) => ['taskResume', 'taskUpdate'].includes(name)), false, 'restoring presentation cannot reopen execution');

    for (const title of ['交付设计稿', '另一项已停止任务']) {
      const done = page.locator('.ba-task-list-row').filter({ has: page.getByText(title, { exact: true }) });
      // Single archive uses the row's own confirmation and leaves a restore receipt.
      await done.getByRole('button', { name: '归档', exact: true }).click();
      await page.getByRole('button', { name: /^归档/, exact: false }).last().click();
      await done.waitFor({ state: 'detached' });
      assert.equal(await done.count(), 0, 'manual archive moves the row out of the current list');
      await page.getByRole('tab', { name: '已归档', exact: true }).click();
      await done.getByRole('button', { name: '恢复展示', exact: true }).click();
      await detail.getByText('恢复展示标记，保持原任务状态', { exact: true }).waitFor();
      await detail.getByRole('button', { name: '确认恢复展示 1 项', exact: true }).click();
      await detail.waitFor({ state: 'hidden' });
      assert.equal(await done.count(), 0, 'restored rows leave the archive');
      await page.getByRole('tab', { name: '当前任务', exact: true }).click();
      assert(await done.isVisible(), 'restoration retains the completed or waiting status in the current list');
      assert.equal(await done.getByRole('button', { name: '恢复展示', exact: true }).count(), 0);
    }

    await render();
    await page.getByRole('button', { name: '归档任务', exact: true }).click();
    await detail.getByRole('region', { name: '归档清单', exact: true }).waitFor();
    for (const label of [/准备周报/, /运行兼容测试/, /确认发布范围/, /交付设计稿/]) {
      await detail.getByRole('checkbox', { name: label }).uncheck();
    }
    await page.evaluate(() => window.control.cleanupPartialId = 'stopped-two');
    await detail.getByRole('button', { name: '确认归档 2 项', exact: true }).click();
    await detail.getByRole('status').getByText('已归档 1 项，1 项待处理', { exact: true }).waitFor();
    await detail.getByText('归档服务暂时不可用', { exact: true }).waitFor();
    assert(await detail.getByRole('checkbox', { name: /另一项已停止任务/ }).isDisabled());
    assert.deepEqual(await page.evaluate(() => window.taskFacts().filter(row => row.cleanup).map(row => row.id)), ['stopped']);
    await page.evaluate(() => delete window.control.cleanupPartialId);
    await detail.getByRole('button', { name: '重试未完成项', exact: true }).click();
    await detail.waitFor({ state: 'hidden' });
    const partialRetries = (await mutations()).filter(([name]) => name === 'taskCleanupCommit');
    assert.deepEqual([...partialRetries[0][1].selectedTaskIds].sort(), ['stopped', 'stopped-two']);
    assert.deepEqual(partialRetries[1][1].selectedTaskIds, partialRetries[0][1].selectedTaskIds);
    assert.equal(partialRetries[0][1].requestId, partialRetries[1][1].requestId);
    assert.deepEqual(await page.evaluate(() => window.taskFacts().filter(row => row.cleanup).map(row => row.id).sort()), ['stopped', 'stopped-two']);

    for (const state of ['loading', 'error', 'empty']) {
      await render();
      await page.evaluate(state => { window.control.cleanupLoading = state === 'loading'; window.control.cleanupPreviewError = state === 'error'; window.control.cleanupEmpty = state === 'empty'; }, state);
      await page.getByRole('button', { name: '归档任务', exact: true }).click();
      const title = { loading: '正在准备归档清单', error: '归档清单暂时无法读取', empty: '没有可归档的任务' }[state];
      await detail.getByText(title, { exact: true }).waitFor();
      if (state === 'empty') assert(await detail.getByRole('region', { name: '未纳入清单', exact: true }).isVisible());
      assert.deepEqual(await mutations(), []);
      await shot('cleanup-' + state);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
