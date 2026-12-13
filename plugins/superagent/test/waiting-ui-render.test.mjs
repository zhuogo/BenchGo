import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { sharedUiStyles } from '../../base/scripts/shared-ui.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const webRequire = createRequire(new URL('../../../deepseek-harness/apps/web/package.json', import.meta.url));
const { chromium } = webRequire('playwright');
const { build } = createRequire(new URL('../../base/package.json', import.meta.url))('esbuild');
const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH || [chromium.executablePath(), 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);

// Render production components. Only service responses and the host session boundary are fixtures.
// This is functional validation, not a live Desktop restart or visual acceptance.
async function fixture() {
  const result = await build({
    stdin: { resolveDir: root, loader: 'jsx', contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { TaskWaiting } from './plugins/superagent/client/task-waiting.jsx';
      import { Tasks } from './plugins/superagent/client/tasks.jsx';
      import { QuietChat } from './plugins/superagent/client/quiet-chat.jsx';
      import { AssistantConversation } from './plugins/superagent/client/conversation.jsx';
      import { AssistantHome } from './plugins/superagent/client/home.jsx';
      import css from './plugins/superagent/client/style.css';
      import hostCss from './plugins/base/client/style.css';
      const root = createRoot(document.getElementById('root')); let serial = 0;
      window.renderScenario = (surface, state='data', overrides={}) => {
        window.calls=[];
        const control=window.control={state,fail:false};
        const task={id:'original',title:'核验工作结果',target:'核验工作结果',status:'waiting',instructionRevision:2,resultVersion:3,
          mandate:{source:{channel:'desktop'}}, createdAt:'2026-11-05T10:00:00Z',updatedAt:'2026-11-05T10:02:00Z',
          results:[{instructionRevision:2,version:3,summary:'原结果正文',outcome:'completed'}],...overrides};
        const api=async(name,input)=>{
          window.calls.push([name,input]);
          if(control.state==='loading') return new Promise(()=>{});
          if(control.state==='error'||control.fail) throw Error('测试连接暂不可用');
          if(name==='tasks') return {tasks:control.state==='empty'?[]:[task]};
          if(name==='groupTasks') return {hosts:[]};
          if(name==='goalList') return {goals:[]};
          if(name==='state') return {config:{revision:1}};
          if(name==='taskResume') return control.blocked ? {queued:false,code:'MANDATE_REVOKED'} : {queued:true};
          return {};
        };
        const refresh=()=>{window.calls.push(['refresh']);};
        const resources=(...args)=>window.calls.push(['resources',...args]);
        const home={api,onRefresh:refresh,onOpenResources:resources,threadId:'main',history:{messages:[],notifications:[]},assistantName:'BenchGo'};
        let content;
        if(surface==='waiting') content=<TaskWaiting api={api} task={task} onRefresh={refresh} onOpenResources={resources}/>;
        if(surface==='tasks') content=<Tasks api={api} requestedTask={state==='linked'?{taskId:'original'}:state==='missing'?{taskId:'missing'}:undefined} onOpenGoals={()=>resources('goals')}/>;
        if(surface==='chat') {
          const notification={eventId:'wait',type:'task.attention',threadId:'main',taskId:task.id,taskStatus:task.status,currentInstructionRevision:2,currentResultVersion:3,
            currentExecutionControl:task.executionControl,currentResult:task.results[0],currentAttention:task.attentions?.[0],continuationWait:task.continuationWait,text:'请选择本次范围',createdAt:'2026-11-05T10:01:00Z'};
          const events=state==='schedule'?['created','triggered','completed','failed'].map((phase,index)=>({eventId:phase,threadId:'main',type:'schedule.lifecycle',origin:'system',text:'系统定时记录',createdAt:'2026-11-05T10:02:00Z',schedule:{id:'schedule',title:'每日总结',phase,at:'2026-11-05T10:02:00Z',occurrenceAt:'2026-11-05T10:00:00Z',...(index>1?{taskId:'original'}:{})}})):[notification];
          home.history.notifications=state==='empty'?[]:events;
          content=state==='empty'||state==='home'?<AssistantHome {...home} input={{draft:''}} inputActions={{setDraft(){},persistDraft(){}}}/>:<QuietChat home={home} session={{running:false}}/>;
        }
        if(surface==='connection') {
          const ctx={sessions:{retain(){if(control.state==='error')throw Error('test connection');return {ready:control.state==='loading'?new Promise(()=>{}):Promise.resolve(),release(){window.calls.push(['release']);}}}},uiConversation:{binding(){return {activate:view=>window.calls.push(['activate',view])}}}};
          content=<AssistantConversation active={false} ctx={ctx} sessionId='session' SessionProvider={({children})=><>{children}</>} renderSlot={()=><div data-connected=''>聊天已就绪</div>}/>;
        }
        const renderId=++serial;
        root.render(<div className='ba-root' key={renderId} data-fixture-render={renderId}><style>{hostCss}{css}</style><main style={{width:'100%',padding:24}}>{content}</main></div>);
        return renderId;
      };
    ` },
    bundle: true, write: false, outdir: join(root, 'artifacts', 'unused-waiting-test-output'), format: 'iife', jsx: 'automatic',
    nodePaths: [join(root, 'plugins/base/node_modules'), join(root, 'deepseek-harness/apps/web/node_modules')],
    alias: { react: dirname(webRequire.resolve('react/package.json')), 'react-dom': dirname(webRequire.resolve('react-dom/package.json')),
      '@deepseek-ai/dsh-client-ui-primitives': join(root, 'deepseek-harness/packages/client/ui-primitives/src/client/index.ts'),
      '@deepseek-ai/dsh-client-ui-primitives/client': join(root, 'deepseek-harness/packages/client/ui-primitives/src/client/index.ts'),
      '@deepseek-ai/dsh-util-workspace-path': join(root, 'deepseek-harness/packages/util/workspace-path/src/index.ts') },
    loader: { '.css': 'text', '.module.css': 'local-css', '.svg': 'text', '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl' },
    plugins: [sharedUiStyles()], define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'silent',
  });
  const css = result.outputFiles.filter(file => file.path.endsWith('.css')).map(file => file.text).join('\n');
  const js = result.outputFiles.find(file => file.path.endsWith('.js')).text.replaceAll('</script', '<\\/script');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{--dsw-alias-label-primary:#252528;--dsw-alias-label-secondary:#74747c;--dsw-alias-bg-base:#ffffff}html[data-theme=dark]{--dsw-alias-label-primary:#ededf1;--dsw-alias-label-secondary:#a7a7b2;--dsw-alias-bg-base:#1b1b20}body{margin:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:system-ui,sans-serif}${css}</style></head><body><div id="root"></div><script>${js}</script></body></html>`;
}

test('real waiting controls and chat/task connection states remain actionable and version-bound', { skip: !executablePath && 'Chromium/Edge is required' }, async () => {
  const html = await fixture();
  const browser = await chromium.launch({ headless: true, executablePath });
  try {
    const page = await browser.newPage();
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => route.request().url() === 'http://localhost/' ? route.fulfill({ contentType: 'text/html', body: html }) : route.abort());
    page.setDefaultTimeout(5000);
    await page.goto('http://localhost/');
    const scenario = async (surface, state = 'data', overrides = {}) => {
      const renderId = await page.evaluate(args => window.renderScenario(...args), [surface, state, overrides]);
      await page.locator(`[data-fixture-render="${renderId}"]`).waitFor();
    };
    const calls = () => page.evaluate(() => window.calls);
    const button = name => page.getByRole('button', { name, exact: true });
    const detail = page.getByRole('region', { name: '任务详情', exact: true });
    await scenario('waiting');
    assert.equal(await button('重试核验').count(), 0);
    await button('刷新记录').click();
    assert.deepEqual((await calls()).slice(0, 1), [['refresh']]);
    assert.equal(await button('停止任务').count(), 0);
    assert.equal((await button('刷新记录').innerText()).trim(), '');
    // Tasks parked by the execution-time gate removed on 2026-11-06 resume without added time.
    await scenario('waiting', 'data', { continuationWait: { code: 'EXECUTION_BUDGET_EXHAUSTED', sourceResultVersion: 3 } });
    assert.equal(await page.getByRole('button', { name: /增加10分钟|额度/ }).count(), 0);
    await button('恢复原任务').click();
    assert.deepEqual((await calls())[0], ['taskResume', { taskId: 'original', expectedResultVersion: 3 }]);
    await page.evaluate(() => window.control.blocked = true);
    await button('恢复原任务').click();
    await page.getByRole('alert').waitFor();
    assert.match(await page.getByRole('alert').innerText(), /MANDATE_REVOKED/);
    for (const code of ['EXECUTION_EFFECTS_UNKNOWN', 'EXECUTION_NOT_VERIFIED', 'EXECUTION_STOP_UNCONFIRMED']) {
      await scenario('waiting', 'data', { continuationWait: { code, sourceResultVersion: 3 } });
      await button('刷新记录').waitFor();
      assert.equal(await page.getByRole('button', { name: /继续|恢复|重试核验/ }).count(), 0);
      await button('刷新记录').click();
      assert.deepEqual(await calls(), [['refresh']]);
      assert.equal(await button('停止任务').count(), 0);
    }
    const screenshots = process.env.BENCHGO_WAITING_SCREENSHOTS;
    await scenario('waiting', 'data', { execution: { uncertainty: { reasonCode: 'session-interrupted', instructionRevision: 2, reason: '执行中断，等待继续。' } } });
    await button('继续原任务').click();
    assert.deepEqual((await calls())[0], ['taskResume', { taskId: 'original' }]);
    if (screenshots) await mkdir(screenshots, { recursive: true });
    const uncertainty = { reasonCode: 'WORKER_TURN_INCOMPLETE', reason: '执行回合未提交完整结束记录。', attempts: 2, nextCheckAt: 1794218400000, escalated: false };
    for (const theme of ['light', 'dark']) for (const width of [1440, 390]) {
      await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
      await page.setViewportSize({ width, height: 960 });
      for (const [name, overrides] of [
        ['checking', { status: 'waiting', execution: { uncertainty } }],
        ['escalated', { status: 'waiting', execution: { uncertainty: { ...uncertainty, attempts: 4, escalated: true } } }],
        ['missing-evidence', { status: 'waiting', execution: { uncertainty: { ...uncertainty, attempts: 0, nextCheckAt: null, automatic: false, recoveryBlocked: '缺少完整结束证据，不据此重跑。' } } }],
        ['stopping', { status: 'waiting', executionControl: { stopRequested: true }, execution: { stopRequestedAt: 1794218300000, stopConfirmationOverdue: false } }],
        ['stop-overdue', { status: 'waiting', executionControl: { stopRequested: true }, execution: { uncertainty, stopRequestedAt: 1794218300000, stopConfirmationOverdue: true } }],
      ]) {
        await scenario('waiting', 'data', overrides);
        const waiting = page.getByLabel('任务等待状态');
        await waiting.getByText(name.startsWith('stop') ? /后续动作已拦截/ : uncertainty.reason, { exact: !name.startsWith('stop') }).waitFor();
        assert.equal(await waiting.getByText(/自动核查|下次核查|已查 \d+ 次/).count(), 0);
        if (name === 'missing-evidence') {
          await waiting.getByText('缺少完整结束证据，不据此重跑。', { exact: true }).waitFor();
          assert.equal(await waiting.getByText(/正在自动核查|继续自动核查/).count(), 0);
        }
        if (name === 'stop-overdue') await waiting.getByText(/执行端仍未确认退出/).waitFor();
        if (name.startsWith('stop')) assert.equal(await button('停止任务').count(), 0, 'a stopping task cannot issue a second stop');
        assert.equal(await waiting.getByText(/请先核实|核实当前状态/).count(), 0);
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}/${width} fits viewport`);
        assert.deepEqual(await calls(), [], 'status facts do not dispatch verification or repeat Worker work');
        if (screenshots) await page.screenshot({ path: join(screenshots, `${name}-${theme}-${width}.png`), fullPage: true });
      }
    }
    await page.evaluate(() => document.documentElement.dataset.theme = 'light');
    await page.setViewportSize({ width: 1440, height: 960 });
    await scenario('tasks', 'data', { status: 'waiting', execution: { instructionRevision: 2, uncertainty } });
    const row = page.locator('.ba-task-list-row').first();
    assert.equal(await row.getByText(/自动核查|下次核查|已查 2 次/).count(), 0);
    await row.locator('.ba-task-summary').getByText(uncertainty.reason, { exact: true }).waitFor();
    await page.getByRole('tab', { name: '看板', exact: true }).click();
    assert.equal(await page.locator('.ba-task-board').getByText(/自动核查|下次核查|已查 2 次/).count(), 0);
    assert.equal((await calls()).some(([name]) => ['taskResume', 'taskStop'].includes(name)), false);
    const question = { id: 'question', state: 'waiting', origin: 'worker', instructionRevision: 2, resultVersion: 3,
      question: { question: '请选择本次范围', options: [{ label: '全部' }] } };
    await scenario('chat', 'data', { attentions: [question] });
    await page.getByRole('radio', { name: '全部' }).check();
    await button('提交答复').click();
    await page.waitForFunction(() => window.calls.some(([name]) => name === 'taskAnswer'));
    const answer = (await calls()).find(([name]) => name === 'taskAnswer')[1];
    assert.equal(answer.taskId, 'original'); assert.equal(answer.attentionId, 'question'); assert.equal(answer.instructionRevision, 2);
    assert.deepEqual(answer.answer, { selected: ['全部'] });
    await scenario('tasks', 'data', { attentions: [question] });
    await page.locator('.ba-task-list').getByText('核验工作结果', { exact: true }).click();
    await detail.waitFor();
    await detail.getByRole('radio', { name: '全部', exact: true }).check();
    for (const name of ['任务要求', '执行结果', '执行记录']) {
      await detail.getByRole('tab', { name, exact: true }).click();
      assert(await detail.getByLabel('任务等待状态', { exact: true }).isVisible(), 'waiting guidance remains outside detail tabs');
      assert(await detail.getByRole('region', { name: '任务问题', exact: true }).isVisible(), 'the original question remains available in every tab');
      assert(await detail.getByRole('radio', { name: '全部', exact: true }).isChecked(), 'tab switches retain the pending answer');
    }
    assert.equal((await calls()).some(([name]) => name === 'taskAnswer'), false, 'switching tabs never submits an answer');
    await scenario('chat', 'schedule');
    await page.getByLabel('BOT 对话', { exact: true }).waitFor();
    assert.equal(await page.getByText('系统定时记录', { exact: true }).count(), 0);
    assert.equal(await page.getByLabel('定时任务状态', { exact: true }).count(), 0);
    await scenario('chat', 'home', { attentions: [question] });
    const briefTask = page.locator('.ba-home-task');
    await briefTask.waitFor();
    assert.deepEqual(await briefTask.locator(':scope > *').allTextContents(), ['等待', '核验工作结果']);
    await button('管理任务').first().click();
    assert((await calls()).some(([name, next]) => name === 'resources' && next === 'tasks'));
    await scenario('tasks');
    await page.locator('.ba-task-list').getByText('核验工作结果', { exact: true }).click();
    await detail.getByRole('heading').filter({ hasText: '核验工作结果' }).waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0, 'task details remain inside their original container');
    assert(await detail.evaluate(node => !!node.closest('.ba-tasks')));
    await detail.getByRole('button', { name: '返回列表', exact: true }).click();
    await detail.waitFor({ state: 'hidden' });
    await page.locator('.ba-task-list').getByText('核验工作结果', { exact: true }).waitFor();
    await scenario('chat', 'empty');
    await page.locator('.ba-home').waitFor();
    for (const state of ['loading', 'error', 'data']) {
      await scenario('connection', state);
      if (state === 'loading') await page.getByText('正在连接聊天', { exact: true }).waitFor();
      if (state === 'error') {
        await page.getByRole('alert').waitFor();
        await page.evaluate(() => window.control.state = 'data');
        await button('重新连接').click();
      }
      if (state !== 'loading') await page.locator('[data-connected]').waitFor();
    }
    for (const state of ['loading', 'empty', 'error', 'data']) {
      await scenario('tasks', state);
      if (state === 'loading') await page.getByText('正在读取任务', { exact: true }).waitFor();
      if (state === 'empty') {
        await page.getByText('暂无任务', { exact: true }).waitFor();
        assert.equal(await button('添加目标').count(), 0);
        await page.getByText('在协作对话中交办任务。完成的任务会保留在当前列表。', { exact: true }).waitFor();
      }
      if (state === 'error') {
        await page.getByRole('alert').waitFor();
        await page.evaluate(() => window.control.state = 'data');
        await button('重试').click();
      }
      if (state === 'data' || state === 'error') await page.locator('.ba-task-list').getByText('核验工作结果', { exact: true }).waitFor();
    }
    await page.locator('.ba-task-list').getByText('核验工作结果', { exact: true }).click();
    await detail.waitFor();
    assert.equal(await detail.getByRole('button', { name: '停止任务', exact: true }).count(), 0);
    assert.equal(await button('重试核验').count(), 0);
    assert(await button('刷新记录').isVisible());
    await scenario('tasks', 'linked');
    await detail.waitFor();
    assert.equal(await detail.getByRole('heading').filter({ hasText: '核验工作结果' }).count(), 1);
    await scenario('tasks', 'missing');
    await page.getByText('关联任务暂不可用', { exact: true }).waitFor();
    const retriesBefore = (await calls()).filter(([name, input]) => name === 'tasks' && input?.taskId === 'missing').length;
    await detail.getByRole('button', { name: '重试', exact: true }).click();
    await page.waitForFunction(before => window.calls.filter(([name, input]) => name === 'tasks' && input?.taskId === 'missing').length > before, retriesBefore);
    await detail.getByText('关联任务暂不可用', { exact: true }).waitFor();
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
