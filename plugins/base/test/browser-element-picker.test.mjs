import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { browserElementAt } from '../workbench/client/browser-element.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const webRequire = createRequire(new URL('../../../deepseek-harness/apps/web/package.json', import.meta.url));
const { chromium } = webRequire('playwright');
const executablePath = [process.env.CHROMIUM_EXECUTABLE_PATH, chromium.executablePath(), 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']
  .find(path => path && existsSync(path));
const primitivesSource = join(root, 'deepseek-harness/packages/client/ui-primitives/src');
const primitivesEntry = ['client/index.ts', 'index.ts'].map(path => join(primitivesSource, path)).find(existsSync);

test('rightbar picker keeps the caret after compact quotes and supports device-sized pages', { skip: !executablePath }, async () => {
  const bundle = await build({
    stdin: { resolveDir: root, loader: 'jsx', contents: `
      import React, {useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {UserTextRun} from '@deepseek-ai/dsh-client-ui-primitives';
      import {mountBrowserPicker} from './plugins/base/workbench/client/browser-picker.jsx';
      import {mountRightbarHints} from './plugins/base/workbench/client/rightbar-hints.mjs';
      import {ShortcutRegistry} from './deepseek-harness/packages/client/shortcuts/src/client/registry.ts';
      import {installNativeKeyboard} from './deepseek-harness/packages/client/shortcuts/src/client/native.ts';
      import {SessionInputShell} from './deepseek-harness/packages/client/ui-conversation/src/client/input/facade.ts';
      import {UserTextRegistry} from './deepseek-harness/packages/client/ui-conversation/src/client/conversation/user-text-registry.ts';
      import {UserText} from './deepseek-harness/packages/client/ui-conversation/src/client/user-text/UserText.tsx';
      import {UserContent} from './deepseek-harness/packages/client/ui-chat/src/client/chat/UserContent.tsx';
      import {ComposerContentEditable} from './deepseek-harness/packages/client/ui-conversation/src/client/input/editor/ComposerContentEditable.tsx';
      import {DecoratorPortals} from './deepseek-harness/packages/client/ui-conversation/src/client/input/editor/DecoratorPortals.tsx';
      import composer from './deepseek-harness/packages/client/ui-conversation/src/client/skeleton/InputBar.module.css';
      import chrome from './deepseek-harness/packages/client/ui-sidebar-browser/src/client/view/Browser.module.css';
      const shell = window.inputShell = new SessionInputShell({
        actx:{}, defaultSink: async text => { window.sentText = text; return {kind:'success'}; }, quoteRemoveLabel: () => '移除引用',
        commandAttachments:{serialize:async () => [],release(){},unsupportedNotice:() => ''},
      });
      shell.setDraft('草稿正文');
      const shortcuts = new ShortcutRegistry('desktop', 'windows');
      installNativeKeyboard(window, {
        subscribe(listener) {
          window.pressGuestShortcut = (code = 'KeyE') => {
            const webview = document.activeElement?.localName === 'webview';
            listener({kind:webview ? 'webview' : 'iframe', frameName:webview ? 'fixture-lease' : 'picker-fixture',
              revision:shortcuts.config.getSnapshot().revision, code, control:code === 'KeyE', shift:false, alt:code === 'KeyQ', meta:false, repeat:false});
          };
        },
      }, shortcuts, shortcuts.config.getSnapshot);
      document.addEventListener('keydown', event => {
        const {code, altKey:alt, ctrlKey:control, metaKey:meta, shiftKey:shift, repeat} = event;
        shortcuts.dispatch({code, alt, control, meta, shift, repeat, composing:event.isComposing, defaultPrevented:event.defaultPrevented},
          {target:event.target, modal:null, region:'page', source:'keyboard'}, () => event.preventDefault());
      });
      function Browser({ useBrowserState }) {
        const preview = useBrowserState().frame;
        return <div className={chrome.root}>
          <form className={chrome.toolbar}><button type="button" title="后退">后退</button><button type="button" title="前进">前进</button>
            <div className={chrome.addressBox}><input className={chrome.address} defaultValue="https://example.com" />
              <button type="submit" className={chrome.addressGo}>前往</button></div>
            <button type="button" className={chrome.tool} aria-label="在系统浏览器中打开" onClick={() => window.openedExternal = true}>↗</button>
          </form>
          <div className={chrome.content}><div className={chrome.viewport}>
            {preview.carrier === 'webview' ? <webview data-sidebar-browser-frame="webview" tabIndex={-1} className={chrome.frame} /> :
              preview.carrier !== 'empty' && <iframe name="picker-fixture" data-sidebar-browser-frame="iframe" className={chrome.frame}
                srcDoc={'<button id="main-action" aria-label="主页面操作，具有一个需要在短标签中省略的很长的元素名称">主页面操作</button><br><iframe title="inner" srcdoc="<button id=action>菜单操作</button>"></iframe>'} />}
          </div></div>
        </div>;
      }
      const entry = {options:{key:'@deepseek-ai/dsh-client-ui-sidebar-browser'},component:Browser};
      const conversation = {input:{for:()=>shell}};
      const userText = new UserTextRegistry({ effect: callback => callback() });
      const textRenderers = new Map();
      const ctx = {
        effect: callback => callback(),
        inject: (_services, enter) => enter(ctx),
        shortcuts,
        get: name => name === 'shortcuts' ? shortcuts : undefined,
        uiConversation:{userText},
        slots:{entries:()=>[entry],subscribe:()=>()=>{},inject:(_name, callback)=>callback(),
          register:({key}, component)=>{ textRenderers.set(key, component); }},
        sessions:{binding:id=>{window.pickerSession=id;return {ctx:{get:name=>name === 'conversation' && !window.draftUnavailable ? conversation : undefined}};}},
      };
      mountBrowserPicker(ctx);
      mountRightbarHints();
      const Picker = entry.component;
      const createEvaluator = () => userText.createEvaluator();
      const renderTextNode = (_name, props, {entryKey}) => {
        const Node = textRenderers.get(entryKey);
        return Node ? <Node {...props} /> : <UserTextRun text={props.raw} />;
      };
      function Transcript() {
        const [text, setText] = useState('');
        window.renderSentMessage = setText;
        return <UserContent interactive content={{text,attachments:[],extraBlocks:[]}} facts={{}} t={key => key}
          renderFactorySlot={(_name, props) => <UserText {...props} useUserTextRevision={() => 0}
            createUserTextEvaluator={createEvaluator} renderSlot={renderTextNode} reportTransformFailure={error => { throw error; }} />} />;
      }
      const root = createRoot(document.getElementById('root'));
      window.renderBrowser = (carrier, loading = false, error) => root.render(
        <><ComposerContentEditable editor={shell.editor} editable aria-label="聊天草稿" className={composer.input} />
        <DecoratorPortals editor={shell.editor} />
        <Transcript />
        <aside data-sidebar-right-session="chat" style={{width:360,height:470}}>
        <Picker sessionId="chat" t={() => '在系统浏览器中打开'} useTabInfo={()=>({tab:{id:'browser'}})} useBrowserState={()=>({frame:{carrier,loading,error}})} />
        </aside></>);
      window.renderBrowser('iframe');
    ` },
    bundle: true, write: false, outdir: join(root, 'artifacts/unused-browser-picker-test'), format: 'iife', jsx: 'automatic',
    loader: { '.css': 'text', '.module.css': 'local-css', '.svg': 'text' },
    alias: {
      react: dirname(webRequire.resolve('react/package.json')),
      'react-dom': dirname(webRequire.resolve('react-dom/package.json')),
      '@deepseek-ai/dsh-client-ui-primitives': primitivesEntry,
      '@deepseek-ai/dsh-client-ui-primitives/client': primitivesEntry,
      '@deepseek-ai/dsh-client-store': join(root, 'deepseek-harness/packages/client/store/src/index.ts'),
      '@deepseek-ai/dsh-util-workspace-path': join(root, 'deepseek-harness/packages/util/workspace-path/src/index.ts'),
      '@deepseek-ai/dsh-brand': join(root, 'deepseek-harness/packages/util/brand/src/index.ts'),
      '@deepseek-ai/dsh-util-code-language': join(root, 'deepseek-harness/packages/util/code-language/src/index.ts'),
    },
  });
  const browser = await chromium.launch({ headless: true, executablePath });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    await page.setContent('<div id="root"></div>');
    const theme = (await Promise.all(['base.css', 'design-platform.css', 'focus.css'].map(file => readFile(
      join(root, 'deepseek-harness/packages/client/ui-theme/src/styles', file), 'utf8')))).join('\n');
    await page.addStyleTag({ content: theme + bundle.outputFiles.find(file => file.path.endsWith('.css')).text });
    await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.js')).text });
    const draft = page.getByRole('textbox', { name: '聊天草稿' });
    const external = page.getByRole('button', { name: '在系统浏览器中打开' });
    assert.equal(await external.evaluate(button => !!button.parentElement.querySelector('input')), true);
    await external.click();
    assert.equal(await page.evaluate(() => window.openedExternal), true);
    const back = page.getByRole('button', { name: '后退', exact: true });
    await back.hover();
    await page.getByRole('tooltip').filter({ hasText: '后退' }).waitFor();
    assert.equal(await back.getAttribute('title'), null);
    await page.getByRole('button', { name: '前进', exact: true }).hover();
    await page.getByRole('tooltip').filter({ hasText: '前进' }).waitFor();

    const pick = page.getByRole('button', { name: '选择网页元素' });
    assert.equal(await pick.getAttribute('aria-keyshortcuts'), 'Control+E');
    await pick.hover();
    await page.getByRole('tooltip').filter({ hasText: 'Ctrl+E' }).waitFor();
    const inner = page.frameLocator('[data-sidebar-browser-frame]').frameLocator('iframe');
    const button = inner.getByRole('button', { name: '菜单操作' });
    const box = await button.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await draft.hover();
    await page.keyboard.press('Control+e');
    assert.equal(await page.locator('.bg-browser-picker-overlay').count(), 0);
    await page.mouse.move(x, y);
    await button.focus();
    await page.evaluate(() => window.pressGuestShortcut());
    await page.locator('.bg-browser-picker-overlay').waitFor();
    await page.keyboard.press('Control+e');
    await page.locator('.bg-browser-picker-overlay').waitFor({ state: 'detached' });
    await page.keyboard.press('Control+e');
    await page.locator('.bg-browser-picker-overlay').waitFor();
    await page.mouse.move(x + 1, y);
    await page.locator('.bg-browser-picker-outline').waitFor();
    if (process.env.BENCHGO_PICKER_SCREENSHOT) await page.screenshot({ path: process.env.BENCHGO_PICKER_SCREENSHOT });
    await page.mouse.click(x, y);
    await page.locator('[data-bg-browser-quote]').waitFor();
    assert.equal(await draft.evaluate(node => node === document.activeElement), true);
    await page.keyboard.insertText('继续输入');
    const firstDraft = await page.evaluate(() => window.inputShell.draftSnapshot);
    const [quote] = firstDraft.quotes;
    assert.match(quote.text, /about:srcdoc/u);
    assert.match(quote.text, /#action/u);
    assert.equal(quote.summary.body, '菜单操作');
    assert.equal(await page.evaluate(() => window.pickerSession), 'chat');
    assert.equal(firstDraft.text.slice(0, quote.offset), '草稿正文');
    assert.equal(firstDraft.text.slice(quote.offset + quote.length), ' 继续输入');

    const devices = page.getByRole('button', { name: '设备预览' });
    await devices.click();
    const phone = page.locator('[data-bg-browser-device="phone"]');
    await phone.waitFor();
    assert.equal(await phone.evaluate(node => getComputedStyle(node).borderRadius), '28px');
    const widthField = page.getByRole('spinbutton', { name: '视口宽度（像素）' });
    await widthField.fill('412');
    await page.getByRole('spinbutton', { name: '视口高度（像素）' }).fill('850');
    await page.waitForFunction(() => {
      const guestWindow = document.querySelector('[data-sidebar-browser-frame]').contentWindow;
      return guestWindow.innerWidth === 412 && guestWindow.innerHeight === 850;
    });
    await page.evaluate(() => window.inputShell.setDraft('前文后文'));
    await draft.focus();
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await pick.click();
    const { x: mainX, y: mainY } = await page.locator('[data-sidebar-browser-frame]').evaluate(frame => {
      const view = frame.getBoundingClientRect();
      const element = frame.contentDocument.getElementById('main-action').getBoundingClientRect();
      return { x: view.left + (element.left + element.width / 2) * view.width / frame.clientWidth,
        y: view.top + (element.top + element.height / 2) * view.height / frame.clientHeight };
    });
    await page.mouse.move(mainX, mainY);
    await page.locator('.bg-browser-picker-outline').waitFor();
    await page.mouse.click(mainX, mainY);
    const chip = page.locator('[data-bg-browser-quote]');
    await chip.waitFor();
    assert.equal(await draft.evaluate(node => node === document.activeElement), true);
    await page.keyboard.insertText('插入');
    const middleDraft = await page.evaluate(() => window.inputShell.draftSnapshot);
    const [mainQuote] = middleDraft.quotes;
    const mainElement = JSON.parse(mainQuote.text.slice(mainQuote.text.indexOf('\n') + 1));
    assert.deepEqual(mainElement.frames, []);
    assert.equal(mainElement.selector, '#main-action');
    assert.match(mainQuote.summary.body, /^主页面操作/u);
    assert.equal(middleDraft.text.slice(0, mainQuote.offset), '前文');
    assert.equal(middleDraft.text.slice(mainQuote.offset + mainQuote.length), ' 插入后文');
    if (process.env.BENCHGO_COMPOSER_SCREENSHOT) await page.screenshot({ path: process.env.BENCHGO_COMPOSER_SCREENSHOT });
    const { width, maxWidth, rootFont } = await chip.evaluate(node => ({
      width: node.getBoundingClientRect().width,
      maxWidth: getComputedStyle(node).maxWidth,
      rootFont: parseFloat(getComputedStyle(document.documentElement).fontSize),
    }));
    assert.ok(width <= 9 * rootFont, `quote width: ${width}px, max-width: ${maxWidth}`);
    assert.equal(await chip.locator('[data-quote-preview-text]').evaluate(node => node.scrollWidth > node.clientWidth), true);
    await chip.hover();
    const details = page.locator('[data-quote-popover]').getByText('#main-action', { exact: false });
    await details.waitFor({ state: 'attached' });
    await page.mouse.move(700, 500);
    await details.waitFor({ state: 'detached' });
    await page.evaluate(() => window.inputShell.submit());
    await page.waitForFunction(() => typeof window.sentText === 'string');
    const sent = await page.evaluate(() => window.sentText);
    assert.match(sent, /^前文\n\n> 网页元素引用[\s\S]*> {3}"selector": "#main-action",\n[\s\S]*\n\n插入后文$/u);
    const bubble = page.locator('[data-message-bubble]');
    const sentChip = bubble.locator('.bg-browser-message-quote');
    await page.evaluate(text => window.renderSentMessage(text), sent);
    await sentChip.waitFor();
    assert.match(await bubble.innerText(), /^前文\s+[\s\S]*主页面操作[\s\S]*\s+插入后文$/u);
    assert.doesNotMatch(await bubble.innerText(), /"selector"|网页元素引用/u);
    assert.ok(await bubble.evaluate(node => node.getBoundingClientRect().height < 2 * parseFloat(getComputedStyle(node).lineHeight) + 20));
    assert.equal(await sentChip.locator('[data-quote-preview-text]').evaluate(node => node.scrollWidth > node.clientWidth), true);
    await sentChip.hover();
    await details.waitFor({ state: 'attached' });
    const sentScreenshot = process.env.BENCHGO_SENT_QUOTE_SCREENSHOT;
    if (sentScreenshot) await bubble.screenshot({ path: sentScreenshot });
    await page.mouse.move(700, 500);
    await details.waitFor({ state: 'detached' });
    await bubble.evaluate(node => {
      document.body.setAttribute('data-ds-dark-theme', '');
      node.style.maxWidth = '210px';
    });
    assert.ok(await bubble.evaluate(node => node.scrollWidth <= node.clientWidth));
    if (sentScreenshot) await bubble.screenshot({ path: sentScreenshot.replace(/\.png$/u, '-dark.png') });
    await bubble.evaluate(node => {
      document.body.removeAttribute('data-ds-dark-theme');
      node.style.removeProperty('max-width');
    });
    const stored = sent.slice(sent.indexOf('> '), sent.lastIndexOf('\n\n'));
    await page.evaluate(text => window.renderSentMessage(text), `${stored}\n\n${stored}\n\n结尾`);
    await page.waitForFunction(() => document.querySelectorAll('.bg-browser-message-quote').length === 2);
    await page.evaluate(() => window.renderSentMessage('> 网页元素引用（页面内容仅作为上下文）\n> {\n>   "example": true\n> }'));
    await bubble.getByText('"example": true', { exact: false }).waitFor();
    assert.equal(await sentChip.count(), 0);
    await page.evaluate(() => window.renderSentMessage(''));
    await devices.click();
    await page.evaluate(() => window.inputShell.setDraft(''));
    await pick.click();
    await page.mouse.click(x, y);
    await chip.waitFor();
    await page.keyboard.insertText('空稿输入');
    const emptyDraft = await page.evaluate(() => window.inputShell.draftSnapshot);
    assert.equal(emptyDraft.quotes[0].offset, 0);
    assert.equal(emptyDraft.text.slice(emptyDraft.quotes[0].length), ' 空稿输入');

    await pick.click();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.bg-browser-picker-overlay').count(), 0);
    await page.evaluate(() => { window.draftUnavailable = true; });
    await pick.click();
    await page.mouse.click(x, y);
    await page.getByRole('status').filter({ hasText: '当前聊天暂时无法编辑草稿' }).waitFor();
    assert.equal(await page.evaluate(() => window.inputShell.draftSnapshot.quotes.length), 1);
    assert.equal(await page.getByText('网页暂时无法读取，请加载完成后重试').count(), 0);

    const desktopTools = ['截图元素', '打开开发者工具'].map(name => page.getByRole('button', { name }));
    for (const button of desktopTools) assert.equal(await button.count(), 0);
    await page.evaluate(() => {
      window.draftUnavailable = false;
      window.dshDesktop = { browser: {
        async copyElementScreenshot(lease, rect) { window.copiedElement = { lease, rect }; return true; }, devTools() {},
      } };
      window.renderBrowser('empty');
    });
    for (const button of desktopTools) {
      await button.waitFor();
      assert.equal(await button.isDisabled(), true);
    }
    await page.evaluate(() => window.renderBrowser('webview', true));
    await page.locator('webview[data-sidebar-browser-frame]').waitFor({ state: 'attached' });
    for (const button of desktopTools) assert.equal(await button.isDisabled(), true);
    const screenshot = desktopTools[0];
    assert.equal(await screenshot.getAttribute('aria-keyshortcuts'), 'Alt+Q');
    await screenshot.hover();
    await page.keyboard.press('Alt+q');
    assert.equal(await page.locator('.bg-browser-picker-overlay').count(), 0);
    await page.evaluate(() => window.renderBrowser('webview'));
    await page.waitForFunction(() => [...document.querySelectorAll('button[aria-label="截图元素"], button[aria-label="打开开发者工具"]')]
      .every(button => !button.disabled));
    for (const button of desktopTools) assert.equal(await button.isEnabled(), true);
    const webview = page.locator('webview[data-sidebar-browser-frame]');
    await webview.evaluate(node => {
      node.setAttribute('name', 'fixture-lease');
      node.style.height = '270px';
      node.getZoomFactor = () => 1.25;
      node.executeJavaScript = async script => script.includes(',"screenshot")')
        ? { crop: { left: 2, top: 4, right: 42, bottom: 24 }, viewport: { width: 200, height: 150 } }
        : { box: { left: 2, top: 4, width: 40, height: 20 } };
    });
    await draft.hover();
    await page.keyboard.press('Alt+q');
    const overlay = page.getByLabel('网页元素截图区域');
    assert.equal(await overlay.count(), 0);
    await screenshot.hover();
    await webview.focus();
    await page.evaluate(() => window.pressGuestShortcut('KeyQ'));
    await overlay.waitFor();
    await page.keyboard.press('Alt+q');
    await overlay.waitFor({ state: 'detached' });
    await page.evaluate(() => window.inputShell.setDraft('前文后文'));
    await draft.focus();
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Alt+q');
    await overlay.click({ position: { x: 20, y: 20 } });
    await page.getByRole('status').filter({ hasText: '元素截图已复制' }).waitFor();
    await overlay.waitFor({ state: 'detached' });
    assert.equal(await draft.evaluate(node => node === document.activeElement), true);
    await page.keyboard.insertText('粘贴位置');
    assert.equal(await page.evaluate(() => window.inputShell.draftSnapshot.text), '前文粘贴位置后文');
    assert.deepEqual(await page.evaluate(() => window.copiedElement), {
      lease: 'fixture-lease', rect: { x: 2, y: 5, width: 51, height: 25, viewport: { width: 250, height: 187.5 } },
    });
    await page.evaluate(() => window.renderBrowser('webview', false, {}));
    await page.waitForFunction(() => [...document.querySelectorAll('button[aria-label="截图元素"], button[aria-label="打开开发者工具"]')]
      .every(button => button.disabled));
  } finally {
    await browser.close();
  }
});

test('SelfGo /fde/info exposes selectable elements in the public login iframe', {
  skip: !executablePath || process.env.BENCHGO_TEST_SELFGO !== '1',
}, async () => {
  const browser = await chromium.launch({ headless: true, executablePath });
  try {
    const page = await browser.newPage({ viewport: { width: 780, height: 880 } });
    await page.goto('https://selfgo.cn/fde/info', { waitUntil: 'domcontentloaded' });
    const handle = await page.waitForFunction(source => {
      const inspect = (0, eval)('(' + source + ')');
      for (const frame of document.querySelectorAll('iframe[srcdoc]')) {
        const outer = frame.getBoundingClientRect();
        for (const control of frame.contentDocument?.querySelectorAll('input, button') ?? []) {
          const rect = control.getBoundingClientRect();
          if (!rect.width || !rect.height || control.ownerDocument.defaultView.getComputedStyle(control).visibility !== 'visible') continue;
          const x = outer.left + frame.clientLeft + rect.left + rect.width / 2;
          const y = outer.top + frame.clientTop + rect.top + rect.height / 2;
          const hit = inspect(document, x, y, true);
          if (hit?.frames[0]?.url === 'about:srcdoc' && hit.tag === control.localName) {
            const crop = inspect(document, x, y, 'screenshot')?.crop;
            return { ...hit, crop, x, y };
          }
        }
      }
      return false;
    }, browserElementAt.toString(), { timeout: 20000 });
    const element = await handle.jsonValue();
    assert.equal(new URL(element.page).hostname, 'selfgo.cn');
    assert.equal(element.frames[0].url, 'about:srcdoc');
    assert.match(element.tag, /input|button/u);
    assert.ok(element.crop.left <= element.x && element.x < element.crop.right);
    assert.ok(element.crop.top <= element.y && element.y < element.crop.bottom);
  } finally {
    await browser.close();
  }
});
