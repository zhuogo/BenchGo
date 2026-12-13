import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sharedUiStyles } from '../../base/scripts/shared-ui.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const require = createRequire(new URL('../../../deepseek-harness/apps/web/package.json', import.meta.url));
const { chromium } = require('playwright');
const { build } = createRequire(new URL('../../base/package.json', import.meta.url))('esbuild');
const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH || [chromium.executablePath(), 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);

test('group resources open in the owner workbench with its draft and exact target intact', { skip: !executablePath }, async () => {
  const bundle = await build({ stdin: { resolveDir: root, loader: 'jsx', contents: `
    import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
    import {ResourceStage} from './plugins/link/client/resource-navigation.jsx';
    import css from './plugins/base/client/style.css';
    const device={id:'observed-device',name:'目标设备',hostId:'target-host',authorizationId:'viewer-grant',groupMember:true,sharedTerminal:true};
    const ownerTask={deviceId:'issuer-ssh-alias',authorizationId:'original-grant',ownerHostId:'issuer',taskId:'order',executionId:'execution'};
    const open=(resource,onReturn)=>({device,resource,onReturn,requestId:crypto.randomUUID()});
    function Fixture(){const [target,setTarget]=useState(null),[draft,setDraft]=useState('');
      return <><style>{css}</style><div className="cmd-shell-frame"><aside>
        <button onClick={()=>setTarget(open({kind:'projects',resourceId:'target-project'}))}>打开项目</button>
        <button onClick={()=>setTarget(open({kind:'sessions',resourceId:'shared-id',ownerTask,file:{path:'result.txt',line:16}},()=>{window.returned=true}))}>打开交付文件</button>
        </aside><main className="centerCol" style={{minHeight:600}}><label>原工作台草稿 <textarea value={draft} onChange={event=>setDraft(event.target.value)}/></label></main></div>
        <ResourceStage target={target} onClose={()=>setTarget(null)}/></>;
    }
    globalThis.__DSH_LINK_GROUP_RESOURCES__=true;
    document.addEventListener('benchgo:device-manage',event=>{window.terminal=event.detail;});
    createRoot(document.getElementById('root')).render(<Fixture/>);
  ` }, bundle: true, write: false, outdir: join(root, 'artifacts/unused-group-resource'), format: 'iife', jsx: 'automatic', loader: { '.css': 'text', '.svg': 'text', '.module.css': 'local-css' },
  nodePaths: [join(root, 'plugins/base/node_modules'), join(root, 'deepseek-harness/apps/web/node_modules')],
  alias: { react: dirname(require.resolve('react/package.json')), 'react-dom': dirname(require.resolve('react-dom/package.json')),
    '@deepseek-ai/dsh-util-workspace-path': join(root, 'deepseek-harness/packages/util/workspace-path/src/index.ts') },
  plugins: [{ name: 'official-resource-primitives', setup(build) {
    build.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives(?:\/client)?$/ }, () => ({ path: 'primitives', namespace: 'official-resource' }));
    build.onLoad({ filter: /.*/, namespace: 'official-resource' }, () => ({ loader: 'ts', resolveDir: root, contents: `
      export {Tooltip} from './deepseek-harness/packages/client/ui-primitives/src/client/Tooltip.tsx';
      export {Menu} from './deepseek-harness/packages/client/ui-primitives/src/client/Menu.tsx';
    ` }));
  } }, sharedUiStyles()] });
  const browser = await chromium.launch({ headless: true, executablePath });
  try {
    const page = await browser.newPage(), calls = [], errors = [];
    let fileText = '目标项目文件内容', fileVersion = 'v1';
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === '/asset.js') return route.fulfill({ contentType: 'application/javascript', body: bundle.outputFiles.find(file => file.path.endsWith('.js')).text });
      if (pathname === '/workbench/api/group-resources') {
        const input = route.request().postDataJSON();
        calls.push(input);
        if (input.action === 'executionSession') {
          assert.equal(input.hostId, 'target-host');
          assert.equal(input.deviceId, 'issuer-ssh-alias');
          assert.equal(input.authorizationId, 'original-grant');
          return route.fulfill({ json: { hostId: input.hostId, sessionId: input.sessionId, file: { text: '执行结果', lines: 1, eof: true } } });
        }
        assert.equal(input.action, 'groupResource');
        assert.equal(input.deviceId, 'observed-device');
        assert.equal(input.expectedAuthorizationId, 'viewer-grant');
        const command = input.command;
        if (command.action === 'saveFileText') {
          assert.equal(command.id, 'shared-id');
          assert.equal(command.path, '/remote/project/remote.txt');
          if (command.version !== fileVersion) return route.fulfill({ status: 409, json: { error: '目标文件已被修改，编辑内容仍在。' } });
          fileText = command.text;
          fileVersion = 'v2';
          return route.fulfill({ json: { hostId: 'target-host', authorizationId: 'viewer-grant', value: { version: fileVersion } } });
        }
        const value = {
          projectDetails: { id: 'target-project', title: '其他设备的项目', path: '/remote/project' },
          projectSessions: { items: [{ id: 'shared-id', title: '目标会话' }], hasMore: false },
          history: { messages: [{ id: 'msg', role: 'assistant', text: '此消息来自目标设备' }], running: false },
          files: { path: '', entries: [{ name: 'remote.txt', type: 'file' }] },
          file: { text: fileText, lines: 1, eof: true },
          openFileText: { text: fileText, version: fileVersion, path: '/remote/project/remote.txt' },
          terminalOpen: { id: 'target-terminal', title: '目标 shell · /remote/project' },
          terminalRead: { output: '', offset: 0, closed: false },
          terminalResize: { ok: true },
          terminalClose: { ok: true },
          gitStatus: { isRepo: true, root: '/remote/project', repositories: ['/remote/project'], branch: 'main', entries: [{ path: 'remote.txt', xy: '.M' }] },
          gitDiff: { diff: '+目标项目 Git 差异' },
        }[command.action];
        if (command.action === 'gitDiff') assert.deepEqual(command, { action: 'gitDiff', id: 'shared-id', repository: '/remote/project', path: 'remote.txt', staged: false });
        assert.ok(value, command.action);
        return route.fulfill({ json: { hostId: 'target-host', authorizationId: 'viewer-grant', value } });
      }
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div><script src="/asset.js"></script>' });
    });
    await page.goto('http://localhost/workbench/');
    const draft = page.getByLabel('原工作台草稿');
    await draft.fill('本机未提交的输入');
    await page.getByRole('button', { name: '打开项目' }).click();
    await page.getByRole('heading', { name: '其他设备的项目' }).waitFor();
    await page.getByRole('button', { name: '目标会话' }).click();
    await page.getByText('此消息来自目标设备').waitFor();
    await page.getByRole('button', { name: 'SSH 终端', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.terminal), { deviceId: 'observed-device', hostId: 'target-host', terminal: true });
    await page.getByRole('button', { name: '项目终端', exact: true }).click();
    await page.getByText('目标 shell · /remote/project').waitFor();
    await page.locator('.xterm').waitFor();
    await page.getByRole('button', { name: 'Git 变更', exact: true }).click();
    await page.getByRole('button', { name: '未暂存差异' }).click();
    await page.getByText('+目标项目 Git 差异').waitFor();
    await page.getByRole('button', { name: '项目文件' }).click();
    await page.getByRole('button', { name: 'remote.txt' }).click();
    await page.getByText('目标项目文件内容').waitFor();
    await page.getByRole('button', { name: '编辑文件' }).click();
    const editor = page.getByRole('textbox', { name: '目标文件内容' });
    await editor.fill('从原工作台保存');
    await page.getByRole('button', { name: '保存到目标设备' }).click();
    await page.getByText('已保存', { exact: true }).waitFor();
    assert.equal(fileText, '从原工作台保存');
    fileVersion = 'changed-on-target';
    await editor.fill('保留这份草稿');
    await page.getByRole('button', { name: '保存到目标设备' }).click();
    await page.getByRole('alert').filter({ hasText: '目标文件已被修改' }).waitFor();
    assert.equal(await editor.inputValue(), '保留这份草稿');
    assert.equal(fileText, '从原工作台保存');
    await page.getByRole('button', { name: '放弃编辑' }).click();
    await page.getByText('从原工作台保存').waitFor();
    await page.getByRole('button', { name: '关闭资源' }).click();
    assert.equal(await draft.inputValue(), '本机未提交的输入');
    await page.getByRole('button', { name: '打开交付文件' }).click();
    await page.getByText('执行结果').waitFor();
    assert.equal(await page.getByRole('button', { name: '编辑文件' }).count(), 0);
    assert.equal(await page.locator('iframe').count(), 0);
    assert.equal(await page.getByRole('textbox', { name: '发送到目标会话' }).count(), 0);
    await page.getByRole('button', { name: '返回原任务' }).click();
    assert.equal(await page.evaluate(() => window.returned), true);
    assert.equal(new URL(page.url()).pathname, '/workbench/');
    assert.equal(await draft.inputValue(), '本机未提交的输入');
    assert.equal(calls.some(call => call.action === 'select'), false);
    assert.ok(calls.some(call => call.command?.action === 'terminalClose' && call.command.id === 'shared-id' && call.command.terminalId === 'target-terminal'));
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
