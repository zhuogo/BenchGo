import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sharedUiStyles } from '../../base/scripts/shared-ui.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const require = createRequire(new URL('../../../deepseek-harness/apps/web/package.json', import.meta.url));
// Reuse the pinned official ESM client when this worktree shares its built dependency tree.
const checkout = join(root, 'deepseek-harness');
const official = existsSync(join(checkout, 'packages/api/gateway/lib/client.node.js')) ? checkout : dirname(realpathSync(join(checkout, 'node_modules')));
const requireOfficial = createRequire(join(official, 'packages/api/gateway/package.json'));
const { chromium } = require('playwright');
const { build } = createRequire(new URL('../../base/package.json', import.meta.url))('esbuild');
const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH || [chromium.executablePath(), 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);

async function fixture() {
  const bundle = await build({ stdin: { resolveDir: root, loader: 'jsx', contents: `
    import React,{useEffect,useState} from 'react';import {createRoot} from 'react-dom/client';
    import {AssistantPage,AssistantSidebarEntry,createSidebarBot} from './plugins/superagent/client/index.jsx';
    import {GroupBotChat} from './plugins/superagent/client/group-bot-chat.jsx';
    import {installIconSprite} from './deepseek-harness/packages/client/ui-theme/src/client/icon-sprite.ts';
    import css from './plugins/superagent/client/style.css';import hostCss from './plugins/base/client/style.css';
    import tokens from './deepseek-harness/packages/client/ui-theme/src/styles/design-platform.css';import themeBase from './deepseek-harness/packages/client/ui-theme/src/styles/base.css';
    installIconSprite({effect:effect=>effect(),on(){}},undefined);
    const panel={activePanelId:'benchgo-assistant'};
    const ctx={inject:()=>({dispose(){}}),layout:{panelInfo:{getSnapshot:()=>panel,subscribe:()=>()=>{}},selectPanel:id=>window.openedPanels.push(id)}};
    window.openedPanels=[];window.threadEvents=[];
    document.addEventListener('benchgo:assistant-thread',event=>window.threadEvents.push(event.detail));
    const api=async(action,args,signal)=>{
      const response=await fetch('/api/commander/assistant',{method:'POST',body:JSON.stringify({action,...args}),signal});
      const value=await response.json();
      if(!response.ok)throw Object.assign(new Error(value.error),{status:response.status});
      return value;
    };
    function App(){
      const [bot,setBot]=useState(null);
      useEffect(()=>{
        const open=event=>setBot(event.detail);
        document.addEventListener('benchgo:assistant-group-bot',open);
        return ()=>document.removeEventListener('benchgo:assistant-group-bot',open);
      },[]);
      if(location.search==='?picker') return <><style>{tokens}{themeBase}{hostCss}{css}</style>
        <div style={{display:'flex',height:'100%'}}><aside style={{width:164}} className="cmd-projects"><AssistantSidebarEntry ctx={ctx}/></aside><AssistantPage ctx={ctx}/></div></>;
      return <><style>{tokens}{themeBase}{hostCss}{css}</style><aside style={{width:208}}><div className="cmd-projects"><button onClick={()=>void createSidebarBot(ctx)}>新建 BOT</button><AssistantSidebarEntry ctx={ctx}/></div></aside><main><div hidden={!!bot}><textarea aria-label='当前草稿' defaultValue='保留这段草稿'/><div aria-label='全局任务'>所有来源的任务</div></div>{bot&&<GroupBotChat bot={bot} api={api} onClose={()=>setBot(null)}/>}</main></>;
    }
    createRoot(document.getElementById('root')).render(<App/>);
  ` }, bundle: true, write: false, outdir: join(root, 'artifacts', 'unused-sidebar-list-test'), format: 'iife', jsx: 'automatic',
    nodePaths: [join(root, 'plugins/base/node_modules'), join(root, 'deepseek-harness/apps/web/node_modules')],
    alias: { react: dirname(require.resolve('react/package.json')), 'react-dom': dirname(require.resolve('react-dom/package.json')),
      '@deepseek-ai/dsh-util-workspace-path': join(root, 'deepseek-harness/packages/util/workspace-path/src/index.ts'),
      '@deepseek-ai/dsh-api-gateway/client': requireOfficial.resolve('@deepseek-ai/dsh-api-gateway/client') },
    loader: { '.css': 'text', '.module.css': 'local-css', '.svg': 'text', '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl' }, plugins: [{ name: 'official-sidebar-primitives-source', setup(build) {
      // Use the pinned official components directly when workspace lib outputs are absent.
      build.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives(?:\/client)?$/ }, () => ({ path: 'primitives', namespace: 'official-source' }));
      build.onLoad({ filter: /.*/, namespace: 'official-source' }, () => ({ loader: 'ts', resolveDir: root, contents: `
        export {Tooltip} from './deepseek-harness/packages/client/ui-primitives/src/client/Tooltip.tsx';
        export {Modal} from './deepseek-harness/packages/client/ui-primitives/src/client/Modal.tsx';
        export {Menu} from './deepseek-harness/packages/client/ui-primitives/src/client/Menu.tsx';
        export {Switch} from './deepseek-harness/packages/client/ui-primitives/src/client/Switch.tsx';
        export {MarkdownText} from './deepseek-harness/packages/client/ui-primitives/src/client/markdown/MarkdownText.tsx';
        export {writeClipboard} from './deepseek-harness/packages/client/ui-primitives/src/client/clipboard.ts';
        export * from './deepseek-harness/packages/client/ui-primitives/src/client/icons/index.tsx';
      ` }));
    } }, sharedUiStyles()], define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'silent' });
  const script = bundle.outputFiles.find(file => file.path.endsWith('.js')).text;
  const styles = bundle.outputFiles.filter(file => file.path.endsWith('.css')).map(file => file.text).join('\n');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${styles}body{margin:0;font-family:var(--dsw-font-family,Arial,sans-serif);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}#root{height:100vh}.ba-root{min-width:0!important}</style></head><body><div id="root"></div><script>${script.replaceAll('</script', '<\\/script')}</script></body></html>`;
}

test('peer BOTs open their own conversations and show only the channels routed to them', { skip: !executablePath && 'Chromium/Edge is required' }, async () => {
  const browser = await chromium.launch({ headless: true, executablePath });
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  const errors = [], calls = [];
  page.on('pageerror', error => errors.push(error.message));
  const html = await fixture();
  const bots = [
    { id: 'default', threadId: 'main', name: '神秘人', pinned: false },
    { id: 'writer', threadId: 'writer-thread', name: '文稿 BOT', pinned: false },
  ];
  const newBotName = '负责搜索资料和整理研究文献的新 BOT';
  const source = (id, key, conversationName, botId) => ({
    id, sessionId: id + '-session', botId, sourceKey: 'channel:' + key.repeat(64),
    source: { channel: 'feishu', sourceType: 'group', conversationId: id, conversationName },
  });
  const threads = [source('default-im', 'a', '原有群聊'), source('writer-im', 'b', '文稿群聊', 'writer')];
  try {
    await page.route('**/*', async route => {
      if (route.request().url() === 'http://localhost/') return route.fulfill({ contentType: 'text/html', body: html });
      if (!route.request().url().endsWith('/api/commander/assistant')) return route.abort();
      const input = route.request().postDataJSON();
      calls.push(input);
      if (input.action === 'listBots') return route.fulfill({ json: bots });
      if (input.action === 'createBot') {
        const bot = { id: 'new', threadId: 'new-thread', name: newBotName, pinned: false };
        bots.push(bot);
        return route.fulfill({ json: bot });
      }
      if (input.action === 'pinBot') {
        const bot = bots.find(bot => bot.id === input.botId);
        bot.pinned = input.pinned;
        return route.fulfill({ json: bot });
      }
      if (input.action === 'state') return route.fulfill({ json: { state: { threads } } });
      if (input.action === 'connectionCatalog') return route.fulfill({ json: { channels: [
        { id: 'feishu', label: '飞书', status: { enabled: true, authentication: 'verified', connection: { state: 'connected' } } },
      ] } });
      return route.fulfill({ status: 400, json: { error: 'Unexpected action' } });
    });
    await page.goto('http://localhost/');
    const writer = page.getByRole('button', { name: '打开 文稿 BOT 对话' });
    await writer.waitFor();
    assert.deepEqual(await page.locator('.ba-card-name').allTextContents(), ['神秘人', '文稿 BOT']);
    const writerMore = page.getByRole('button', { name: '文稿 BOT 的更多操作' });
    const card = await writer.boundingBox();
    const more = await writerMore.boundingBox();
    const avatar = await writer.locator('.benchgo-pet-avatar').boundingBox();
    assert.equal(card.height, 48);
    assert.deepEqual([avatar.width, avatar.height], [32, 32]);
    assert.equal(more.y + more.height / 2, card.y + card.height / 2);
    assert.equal(await writerMore.evaluate(el => getComputedStyle(el).opacity), '0');
    await writer.hover();
    assert.equal(await writerMore.evaluate(el => getComputedStyle(el).opacity), '1');
    await writerMore.click();
    await page.getByRole('menuitem', { name: '置顶', exact: true }).click();
    assert.deepEqual(await page.locator('.ba-card-name').allTextContents(), ['文稿 BOT', '神秘人']);
    assert.deepEqual(calls.find(call => call.action === 'pinBot'), { action: 'pinBot', botId: 'writer', pinned: true });
    assert.deepEqual(await page.evaluate(() => window.openedPanels), []);

    await writer.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '取消置顶', exact: true }).waitFor();
    await page.getByRole('menuitem', { name: '协作资源', exact: true }).waitFor();
    await page.getByRole('menuitem', { name: '通讯', exact: true }).click();
    const chat = page.getByRole('button', { name: '飞书群聊 · 文稿群聊' });
    await chat.waitFor();
    assert.equal(await page.getByRole('button', { name: '飞书群聊 · 原有群聊' }).count(), 0);
    await chat.click();
    assert.equal(await page.evaluate(() => window.threadEvents.at(-1)), 'writer-im');
    await page.getByRole('button', { name: '神秘人 的更多操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '通讯', exact: true }).click();
    await page.getByRole('button', { name: '飞书群聊 · 原有群聊' }).waitFor();
    assert.equal(await chat.count(), 0);

    await page.getByRole('button', { name: '新建 BOT' }).click();
    const newBot = page.getByRole('button', { name: `打开 ${newBotName} 对话` });
    await newBot.waitFor();
    assert.equal(await page.evaluate(() => window.threadEvents.at(-1)), 'new-thread');
    assert.equal(await page.getByLabel('当前草稿').inputValue(), '保留这段草稿');
    assert.equal(await page.getByLabel('全局任务').innerText(), '所有来源的任务');
    await page.locator('aside').evaluate(aside => { aside.style.width = '164px'; });
    assert(await page.locator('aside').evaluate(aside => aside.scrollWidth <= aside.clientWidth));
    assert(await newBot.locator('.ba-card-name').evaluate(name => name.scrollWidth > name.clientWidth && getComputedStyle(name).textOverflow === 'ellipsis'));
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('per-BOT conversation picker switches side chats, restores archived chats and keeps IM on the original channel', { skip: !executablePath }, async () => {
  const browser = await chromium.launch({ headless: true, executablePath });
  try {
    const html = await fixture();
    const page = await browser.newPage({ viewport: { width: 940, height: 720 }, reducedMotion: 'reduce' });
    const errors = [], calls = [];
    page.on('pageerror', error => errors.push(error.message));
    const local = { id: 'default', threadId: 'main', name: '野生BOT' };
    const remote = { id: 'writer', threadId: 'remote-main', name: '文稿 BOT', local: false, hostId: 'mac', hostGeneration: 'mac-1', hostName: 'Mac' };
    const localSide = { id: 'local-side', title: '本机旁聊', sessionId: 'local-session', archived: false };
    const main = { botId: remote.id, hostId: remote.hostId, threadId: remote.threadId, sessionId: 'main-session' };
    const side = { id: 'remote-side', title: '文稿旁聊', sessionId: 'side-session', archived: false };
    const im = { id: 'remote-im', botId: remote.id, sessionId: 'im-session', sourceKey: `channel:${'a'.repeat(64)}`,
      source: { channel: 'feishu', sourceType: 'group', conversationId: 'room', conversationName: '编辑部' } };
    let created = false;
    await page.route('**/*', async route => {
      if (route.request().url() === 'http://localhost/?picker') return route.fulfill({ contentType: 'text/html', body: html });
      if (!route.request().url().endsWith('/api/commander/assistant')) return route.abort();
      const input = route.request().postDataJSON();
      calls.push(input);
      if (input.action === 'listBots') return route.fulfill({ json: [local, remote] });
      if (input.action === 'state') return route.fulfill({ json: { config: { name: local.name, revision: 0, models: [] }, state: { threads: [localSide], bots: [local] } } });
      if (input.action === 'ensure') return route.fulfill({ status: 503, json: { error: '本机模型暂不可用' } });
      if (input.action === 'openBot') return route.fulfill({ json: main });
      if (input.action === 'groupBotThreads') {
        if (input.botId === local.id) return route.fulfill({ json: input.operation === 'list'
          ? { botId: local.id, threads: [localSide] } : { botId: local.id, threadId: localSide.id, sessionId: localSide.sessionId, title: localSide.title } });
        assert.deepEqual([input.hostId, input.hostGeneration, input.botId], [remote.hostId, remote.hostGeneration, remote.id]);
        if (input.operation === 'list') return route.fulfill({ json: { botId: remote.id, threads: created ? [side] : [] } });
        if (input.operation === 'archive') {
          side.archived = input.archived;
          return route.fulfill({ json: { botId: remote.id, threadId: side.id, archived: side.archived } });
        }
        created = true;
        return route.fulfill({ json: { botId: remote.id, threadId: side.id, sessionId: side.sessionId, title: side.title } });
      }
      if (input.action === 'groupBotCommunications') return route.fulfill({ json: { threads: [im, { ...im, id: 'other', botId: 'other', source: { ...im.source, conversationName: '其他群' } }] } });
      if (input.action === 'groupBotConnection') return route.fulfill({ json: { channels: [{ id: 'feishu', label: '飞书', status: { enabled: true, authentication: 'verified', connection: { state: 'connected' } } }] } });
      if (input.action === 'openBotChannel') return route.fulfill({ json: { botId: remote.id, threadId: im.id, sessionId: im.sessionId } });
      if (['groupBotHistory', 'groupBotChannelHistory'].includes(input.action)) return route.fulfill({ json: { messages: [{ seq: 1, text: input.sessionId }], hasMore: false } });
      if (input.action === 'groupBotSend') return route.fulfill({ json: { requestId: input.requestId } });
      return route.fulfill({ status: 400, json: { error: 'Unexpected action' } });
    });
    await page.goto('http://localhost/?picker');
    await page.locator('.ba-root').waitFor({ timeout: 5000 }).catch(error => { throw new Error(errors.join('\n') || error.message); });
    await page.getByRole('button', { name: '对话切换 · 主聊' }).click();
    await page.getByRole('dialog', { name: local.name }).getByRole('button', { name: localSide.title, exact: true }).click();
    await page.getByRole('button', { name: `对话切换 · ${localSide.title}` }).waitFor();
    assert.equal(await page.evaluate(() => window.threadEvents.at(-1)), localSide.id);
    await page.getByRole('button', { name: '打开 文稿 BOT · Mac 对话' }).click();
    const mainPicker = page.getByRole('button', { name: '对话切换 · 主聊' });
    await mainPicker.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: '文稿 BOT' });
    await dialog.getByText('暂无旁聊').waitFor();
    assert.equal(await dialog.evaluate(el => getComputedStyle(el).animationName), 'none');
    assert((await dialog.boundingBox()).y >= (await mainPicker.boundingBox()).y);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert(await mainPicker.evaluate(el => el === document.activeElement));
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await mainPicker.click();
    assert.equal(await dialog.evaluate(el => getComputedStyle(el).animationName), 'ba-picker-enter');
    const mainRow = dialog.getByRole('button', { name: '主聊', exact: true });
    assert((await mainRow.locator('.cmd-ui-icon').boundingBox()).x - (await mainRow.boundingBox()).x < 16);
    await dialog.getByRole('button', { name: '新建旁聊' }).click();
    const sidePicker = page.getByRole('button', { name: '对话切换 · 文稿旁聊' });
    await sidePicker.waitFor();
    await page.getByText('side-session', { exact: true }).waitFor();
    await page.getByRole('textbox', { name: '发消息给 文稿 BOT' }).fill('继续这条旁聊');
    const submit = page.waitForRequest(request => request.postDataJSON()?.action === 'groupBotSend');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    assert.equal((await submit).postDataJSON().threadId, side.id);

    await page.setViewportSize({ width: 420, height: 700 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await sidePicker.click();
    await dialog.getByRole('button', { name: '归档 文稿旁聊' }).waitFor();
    const sheet = await dialog.boundingBox();
    assert.equal(Math.round(sheet.y + sheet.height), 700);
    await dialog.getByRole('button', { name: '归档 文稿旁聊' }).click();
    await mainPicker.click();
    await dialog.getByRole('button', { name: '已归档（1）' }).click();
    await dialog.getByRole('button', { name: '恢复 文稿旁聊' }).click();
    await dialog.getByRole('button', { name: '返回对话' }).click();
    await dialog.getByRole('button', { name: '文稿旁聊', exact: true }).click();
    await sidePicker.click();
    await dialog.getByRole('tab', { name: '渠道' }).click();
    assert.equal(await dialog.getByRole('button', { name: /其他群/ }).count(), 0);
    const channelRow = dialog.getByRole('button', { name: '飞书群聊 · 编辑部' });
    await channelRow.waitFor();
    const rowBounds = await channelRow.boundingBox();
    const iconBounds = await channelRow.locator('.ba-bot-channel-icon').boundingBox();
    const titleBounds = await channelRow.locator(':scope > span').last().boundingBox();
    assert(rowBounds.width > sheet.width - 40);
    assert(iconBounds.x - rowBounds.x < 16);
    assert(titleBounds.x - (iconBounds.x + iconBounds.width) < 16);
    await channelRow.click();
    await page.getByRole('button', { name: '对话切换 · 飞书群聊 · 编辑部' }).click();
    assert.equal(await dialog.getByRole('tab', { name: '渠道' }).getAttribute('aria-selected'), 'true');
    assert(calls.some(call => call.action === 'groupBotChannelHistory' && call.threadId === im.id && call.sessionId === im.sessionId));
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('collaboration scopes remote BOT opening, sending and pinning without selecting a device viewport', { skip: !executablePath }, async () => {
  const browser = await chromium.launch({ headless: true, executablePath });
  try {
    const html = await fixture(), page = await browser.newPage({ hasTouch: true }), calls = [], errors = [];
    const local = { id: 'same-bot', name: '本机 BOT', threadId: 'same-thread', hostId: 'windows', hostGeneration: 'win-1', local: true };
    const remote = { ...local, name: '异机 BOT', hostId: 'mac', hostName: 'Mac', hostGeneration: 'mac-2', local: false };
    let lostReceipt = false;
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      if (route.request().url() === 'http://localhost/') return route.fulfill({ contentType: 'text/html', body: html });
      assert.equal(new URL(route.request().url()).pathname, '/api/commander/assistant');
      const input = route.request().postDataJSON();
      calls.push(input);
      if (input.action === 'listBots') return route.fulfill({ json: [local, remote] });
      const { botId, hostId, hostGeneration } = input;
      assert.deepEqual({ botId, hostId, hostGeneration }, { botId: 'same-bot', hostId: 'mac', hostGeneration: 'mac-2' });
      if (input.action === 'pinBot') {
        remote.pinned = input.pinned;
        return route.fulfill({ json: remote });
      }
      if (input.action === 'openBot') return route.fulfill({ json: { botId, hostId, threadId: 'same-thread', sessionId: 'mac-original' } });
      assert.equal(input.sessionId, 'mac-original');
      if (input.action === 'groupBotHistory') return route.fulfill({ json: {
        messages: Array.from({ length: 20 }, (_, index) => ({
          seq: index + 1, role: 'assistant', text: index === 0 ? 'Mac 的原消息' : `Mac 的历史消息 ${index}`,
        })),
        hasMore: false,
      } });
      if (input.action === 'groupBotSend') {
        if (!lostReceipt) { lostReceipt = true; return route.fulfill({ status: 503, json: { error: '回执待核实' } }); }
        return route.fulfill({ json: { requestId: input.requestId } });
      }
      throw new Error('Unexpected action ' + input.action);
    });
    await page.goto('http://localhost/');
    const remoteMore = page.getByRole('button', { name: '异机 BOT · Mac 的更多操作', exact: true });
    await remoteMore.waitFor();
    assert.equal((await remoteMore.boundingBox()).height, 44);
    await remoteMore.tap();
    await page.getByRole('menuitem', { name: '置顶', exact: true }).click();
    await remoteMore.click();
    await page.getByRole('menuitem', { name: '取消置顶', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '本机 BOT 的更多操作', exact: true }).waitFor();
    await page.getByRole('button', { name: '打开 异机 BOT · Mac 对话' }).click();
    await page.getByText('Mac 的原消息').waitFor();
    await page.addStyleTag({ content: '#root .ba-group-bot-transcript { flex: none; height: 120px; overflow-y: auto; }' });
    const transcript = page.locator('.ba-group-bot-transcript');
    assert.deepEqual(await page.evaluate(() => window.threadEvents), []);
    assert.equal(await page.locator('iframe').count(), 0);
    const composer = page.getByRole('textbox', { name: '发消息给 异机 BOT' });
    await composer.fill('继续原对话');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await page.getByRole('alert').getByText(/回执待核实/).waitFor();
    assert.equal(await composer.inputValue(), '继续原对话');
    const scrollTop = await transcript.evaluate(async element => {
      element.scrollTop = 150;
      await new Promise(requestAnimationFrame);
      return element.scrollTop;
    });
    assert.equal(scrollTop, 150);
    await page.getByRole('button', { name: '返回原工作台' }).click();
    await page.getByRole('button', { name: '打开 异机 BOT · Mac 对话' }).click();
    await page.getByText('Mac 的原消息').waitFor();
    assert.equal(await composer.inputValue(), '继续原对话');
    assert.equal(await transcript.evaluate(element => element.scrollTop), 150);
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.ba-group-bot-composer textarea').value === '');
    const sends = calls.filter(row => row.action === 'groupBotSend');
    assert.equal(sends.length, 2);
    assert.equal(sends[0].requestId, sends[1].requestId);
    await page.getByRole('button', { name: '返回原工作台' }).click();
    assert.equal(await page.getByRole('textbox', { name: '当前草稿' }).inputValue(), '保留这段草稿');
    remote.online = false;
    await page.evaluate(() => document.dispatchEvent(new Event('benchgo:assistant-changed')));
    await page.getByRole('button', { name: '打开 异机 BOT · Mac 对话，离线' }).getByText('离线').waitFor();
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
