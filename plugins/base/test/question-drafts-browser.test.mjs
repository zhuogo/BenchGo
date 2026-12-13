import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const webRequire = createRequire(new URL('../../../deepseek-harness/apps/web/package.json', import.meta.url));
const { chromium } = webRequire('playwright');
const { build } = createRequire(new URL('../package.json', import.meta.url))('esbuild');
const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH || [
  chromium.executablePath(),
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);

test('official question input batches draft writes and uses the latest text for navigation, restore and submission', { skip: !executablePath }, async t => {
  const fixture = await build({
    stdin: { resolveDir: root, loader: 'jsx', contents: `
      import React, {useState, useSyncExternalStore} from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {QuestionComposer} from './deepseek-harness/packages/client/ui-user-questions/src/client/QuestionComposer.tsx';
      import {PendingQuestion} from './deepseek-harness/packages/client/ui-user-questions/src/client/contract/slots.ts';
      import {createQuestionDraftStore} from './deepseek-harness/packages/client/ui-user-questions/src/client/draft-store.ts';
      import {zh} from './deepseek-harness/packages/client/ui-user-questions/src/client/locales.ts';
      import {mountQuestionDrafts} from './plugins/base/interactive/client/question-drafts.jsx';

      const handle = createQuestionDraftStore();
      const entries = [], listeners = new Set();
      const change = () => { for (const listener of listeners) listener(); };
      const slots = {
        inject: (_name, setup) => setup(),
        entries: () => entries,
        subscribe: (_name, listener) => { listeners.add(listener); return () => listeners.delete(listener); },
        register({select, store, priority, inject, locale}, component) {
          const entry = { select, store, options: { priority }, inject, locale, component };
          entries.unshift(entry);
          return () => entries.splice(entries.indexOf(entry), 1);
        },
      };
      if (!location.search.includes('baseline')) mountQuestionDrafts({ slots });
      entries.push({ module: '@deepseek-ai/dsh-client-ui-user-questions', store: handle, options: {},
        select: owner => owner.pendingInteraction, component: QuestionComposer, inject: () => useQuestionCard, locale: 'question' });
      change();
      const entry = entries[0];
      window.usesBenchGoSlot = entry.component !== QuestionComposer;
      window.planReviewUsesOfficialSlot = entries.find(item => item.select({ pendingInteraction: { kind: 'plan-review' } })).component === QuestionComposer;
      if (entry.store !== handle) throw new Error('Expected the official store to be shared');
      const store = entry.store.create('test-session');
      const pending = new PendingQuestion('test-session', [
        { id: 'scope', question: '范围是什么？' },
        { id: 'detail', question: '还有补充吗？' },
      ], 'test-call');
      const useStore = select => useSyncExternalStore(store.subscribe, () => select(store.getSnapshot()));
      const useQuestionCard = (_key, select) => useSyncExternalStore(pending.subscribe, () => select(pending.snapshot()));
      pending.attachRpc({ answer: async answer => { window.answer = answer; return true; } });
      pending.setState('continued');
      window.readDraft = () => JSON.parse(localStorage.getItem(handle.spec.persist + '.test-session'))?.progressByRequest[pending.key];
      function App() {
        const [visible, setVisible] = useState(true);
        window.showQuestion = show => flushSync(() => setVisible(show));
        window.closeQuestion = () => flushSync(() => { pending.close(); setVisible(false); });
        return visible && <entry.component matched={pending} useStore={useStore} actions={store.actions}
          useQuestionCard={useQuestionCard} t={key => zh[key] ?? key} />;
      }
      createRoot(document.getElementById('root')).render(<App />);
    ` },
    bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic', outfile: 'fixture.js',
    alias: { react: dirname(webRequire.resolve('react/package.json')), 'react-dom': dirname(webRequire.resolve('react-dom/package.json')) },
    loader: { '.module.css': 'local-css' },
    plugins: [{ name: 'question-primitives', setup(builder) {
      builder.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives\/client$/ }, args => ({ path: args.path, namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ loader: 'jsx', contents: `
        export const Button = ({variant, size, ...props}) => <button {...props} />;
        export const Tooltip = ({children}) => children;
        export const MarkdownText = ({text}) => <div>{text}</div>;
        export const extractMarkdownPlainText = text => text;
        export const StateDot = () => null;
        const Icon = () => null;
        export { Icon as IconCheckOutlineRegular, Icon as IconChevronDownOutlineRegular, Icon as IconChevronLeftOutlineRegular,
          Icon as IconChevronRightOutlineRegular, Icon as IconChevronUpOutlineRegular, Icon as IconCloseOutlineRegular, Icon as IconEditOutlineRegular };
      ` }));
    } }],
  });
  const browser = await chromium.launch({ headless: true, executablePath });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      const setItem = Storage.prototype.setItem;
      window.writes = 0;
      Storage.prototype.setItem = function (key, value) {
        if (key === 'dsh.user-questions.drafts.v1.test-session') window.writes++;
        return setItem.call(this, key, value);
      };
    });
    await page.route('http://benchgo.test/**', route => route.request().url().endsWith('/fixture.js')
      ? route.fulfill({ contentType: 'application/javascript', body: fixture.outputFiles.find(file => file.path.endsWith('.js')).text })
      : route.fulfill({ contentType: 'text/html', body: '<div id="root"></div><script src="/fixture.js"></script>' }));
    const field = page.getByPlaceholder('输入你的答案');
    const typing = 'quickly typing a longer answer';
    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now() + 1000));
    const start = async path => {
      await page.goto(`http://benchgo.test/${path}`);
      await field.waitFor();
      await page.evaluate(() => { window.writes = 0; });
    };

    await start('?baseline');
    await field.pressSequentially(typing);
    const before = await page.evaluate(() => window.writes);
    assert.equal(before, typing.length);
    await page.evaluate(() => localStorage.clear());

    await start('');
    assert.equal(await page.evaluate(() => window.usesBenchGoSlot && window.planReviewUsesOfficialSlot), true);
    await field.pressSequentially(typing);
    assert.equal(await field.inputValue(), typing);
    assert.equal(await page.evaluate(() => window.writes), 0);
    await page.clock.runFor(300);
    const after = await page.evaluate(() => window.writes);
    assert.equal(after, 1);
    assert.equal(await page.evaluate(() => window.readDraft().drafts[0].custom), typing);
    t.diagnostic(`${typing.length} keystrokes: ${before} storage writes before, ${after} after`);

    const first = '第一题，中文输入';
    await field.fill(first);
    await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true });
    assert.equal(await field.inputValue(), first);
    assert.equal(await page.getByRole('heading', { name: '范围是什么？' }).count(), 1);
    await field.press('Enter');
    await page.getByRole('heading', { name: '还有补充吗？' }).waitFor();
    await field.fill('离开前保留');
    await page.evaluate(() => window.showQuestion(false));
    await field.waitFor({ state: 'detached' });
    await page.evaluate(() => window.showQuestion(true));
    assert.equal(await field.inputValue(), '离开前保留');

    await field.fill('刷新前保留');
    await page.reload();
    assert.equal(await field.inputValue(), '刷新前保留');
    await field.fill('最新答复');
    await field.press('Enter');
    assert.deepEqual(await page.evaluate(() => window.answer), { answers: [
      { id: 'scope', selected: [], custom: first },
      { id: 'detail', selected: [], custom: '最新答复' },
    ] });
    await page.evaluate(() => window.closeQuestion());
    await page.clock.runFor(300);
    assert.equal(await page.evaluate(() => window.readDraft()), undefined);

    await page.reload();
    await field.fill('已经写入的草稿');
    await page.clock.runFor(300);
    assert.equal(await page.evaluate(() => window.readDraft().drafts[0].custom), '已经写入的草稿');
    await page.evaluate(() => window.closeQuestion());
    assert.equal(await page.evaluate(() => window.readDraft()), undefined);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
