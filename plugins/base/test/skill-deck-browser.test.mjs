import { officialTooltipSource } from './official-tooltip-source.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { build } from 'esbuild';
import { sharedUiStyles } from '../scripts/shared-ui.mjs';
import manifest from '../src/skill-deck-manifest.json' with { type: 'json' };

const require = createRequire(new URL('../../../deepseek-harness/apps/web/package.json', import.meta.url));
const { chromium } = require('playwright');
const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH || (existsSync(chromium.executablePath()) ? chromium.executablePath() : 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe');
const output = process.env.BENCHGO_SKILLS_TEST_OUTPUT || fileURLToPath(new URL('../../../artifacts/skills-fusion/', import.meta.url));

test('real skill library renders four states and completes preview/install/refresh on desktop and phone', { skip: !existsSync(executablePath) }, async () => {
  const client = fileURLToPath(new URL('../client/', import.meta.url));
  const reactRequire = createRequire(new URL('../../../deepseek-harness/packages/client/ui-renderer/package.json', import.meta.url));
  const script = await build({
    stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client'; import {SkillsLibrary} from './skills-library.jsx'; import shellCss from './style.css';
      const style=document.createElement('style');style.textContent=shellCss;document.head.append(style);
      const rows=${JSON.stringify(manifest.skills.map(({ name, description, category, dependencies }) => ({ name, description, category, dependencies, status: 'not-installed', available: false, installed: false })))};
      const handoff=rows.find(row=>row.name==='handoff');
      const meta={repository:'https://github.com/mattpocock/skills',version:'1.3.2',commit:'d1478fcb',license:'MIT',destination:'C:/Users/Example/.dsh/skills'};
      let installed=false;
      const registered=[{name:'handoff',description:'整理交接文档，让后续会话继续当前工作。',provider:'filesystem',source:'user-dsh',invocation:{userInvocable:true},path:'C:/Users/Example/.dsh/skills/handoff/SKILL.md'},{name:'very-long-skill-name-without-break-points-designed-for-narrow-windows',description:'检查技能名称和介绍在窄屏时的排版。',provider:'filesystem',source:'bundled',invocation:{userInvocable:false}}];
      async function api(action,args){window.calls.push({action,args});if(action==='list')return {available:true,skills:window.mode==='library'?registered:[],projects:[]};
        if(action==='get')return {skill:{content:'Write a handoff.'}};
        if(action==='deckList'){if(window.mode==='loading')return new Promise(()=>{});if(window.mode==='error')throw Error('连接中断');return {...meta,available:true,skills:window.mode==='empty'?[]:rows.map(r=>({...r,installed,status:installed?'installed':r.status}))};}
        if(action==='deckGet')return {...meta,skill:{...handoff,url:meta.repository,content:'---\\nname: handoff\\n---\\nWrite a handoff.',files:['SKILL.md','agents/openai.yaml'],plan:[handoff]},licenseText:'MIT License — Matt Pocock'};
        if(action==='deckInstall'){if(window.failInstall)throw Error('下载失败，请重试');installed=true;return {installed:['handoff']};}}
      const ownedApi=async()=>window.mode==='library'?new Promise(resolve=>{window.finishOwned=()=>resolve({available:true,skills:[{id:'proposed',name:'review-intake',description:'核对任务准入和验收条件。',status:'candidate',content:'Review intake.',revision:1}]});}):{available:true,skills:[]};
      window.calls=[];window.draw=()=>createRoot(document.getElementById('app')).render(<SkillsLibrary api={api} ownedApi={ownedApi}/>);window.draw();`, resolveDir: client, loader: 'jsx' },
    bundle: true, write: false, outdir: fileURLToPath(new URL('../../../artifacts/unused-feedback-test/', import.meta.url)), format: 'iife', platform: 'browser', jsx: 'automatic',
    nodePaths: [fileURLToPath(new URL('../node_modules/', import.meta.url))],
    alias: { react: dirname(reactRequire.resolve('react/package.json')), 'react-dom': dirname(reactRequire.resolve('react-dom/package.json')) },
    loader: { '.css': 'text', '.module.css': 'local-css', '.svg': 'text' }, plugins: [officialTooltipSource(), sharedUiStyles()], logLevel: 'silent',
  });
  const browser = await chromium.launch({ headless: true, executablePath });
  await mkdir(output, { recursive: true });
  try {
    const page = await browser.newPage({ reducedMotion: 'reduce' }), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    async function open(mode, width = 1440) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('about:blank');
      await page.setContent('<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0;padding:24px;font-family:Arial,sans-serif}#app{max-width:1100px;margin:auto}</style></head><body><div id="app"></div></body></html>');
      await page.evaluate(mode => { window.mode = mode; }, mode);
      await page.addStyleTag({content:script.outputFiles.filter(file=>file.path.endsWith('.css')).map(file=>file.text).join('\n')}); await page.addScriptTag({ content: script.outputFiles.find(file=>file.path.endsWith('.js')).text });
      if (mode !== 'library') await page.getByRole('button', { name: '浏览工程技能', exact: true }).click();
    }
    await open('library');
    const installedSkill = page.getByRole('button', { name: /^handoff/ });
    await installedSkill.waitFor();
    assert(await installedSkill.isEnabled());
    await page.screenshot({ path: join(output, 'library-desktop.png'), fullPage: true });
    await installedSkill.focus();
    await page.keyboard.press('Enter');
    await page.getByText('Write a handoff.', { exact: true }).waitFor();
    assert(await page.getByRole('heading', { name: 'handoff' }).evaluate(node => node === document.activeElement));
    await page.evaluate(() => window.finishOwned());
    await page.getByRole('button', { name: '返回列表' }).click();
    assert(await installedSkill.evaluate(node => node === document.activeElement));
    await page.getByRole('button', { name: /^review-intake/ }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addStyleTag({ content: 'body { color-scheme:dark; background:#18191c; --dsw-alias-bg-base:#18191c; --dsw-alias-bg-layer-1:#202125; --dsw-alias-label-primary:#eeeef0; --dsw-alias-label-secondary:#acadb5; --dsw-alias-state-business-primary:#a3adff; }' });
    assert.equal(await page.locator('.bg-skill-toolbar .dowork-select').first().evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(32, 33, 37)');
    assert.equal(await page.getByRole('button', { name: '浏览工程技能' }).evaluate(node => getComputedStyle(node).color), 'rgb(238, 238, 240)');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: join(output, 'library-mobile-dark.png'), fullPage: true });
    for (const [mode, text] of [['loading', '正在读取工程技能'], ['empty', '没有匹配的工程技能'], ['error', '工程技能目录读取失败：连接中断']]) {
      await open(mode); await page.getByText(text, { exact: mode !== 'error' }).first().waitFor();
      await page.screenshot({ path: join(output, mode + '.png'), fullPage: true });
    }
    await open('data');
    await page.getByText(manifest.skills.find(row => row.name === 'handoff').description, { exact: true }).waitFor();
    const descriptions = await page.locator('.bg-skill-description').allTextContents();
    assert.deepEqual(descriptions, manifest.skills.map(row => row.description));
    await page.getByRole('button', { name: /^handoff/ }).click();
    await page.getByText('Write a handoff.', { exact: false }).waitFor();
    await page.evaluate(() => { window.failInstall = true; });
    await page.getByRole('button', { name: '安装技能', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '下载失败' }).waitFor();
    assert.equal(await page.getByRole('button', { name: '安装技能', exact: true }).isEnabled(), true);
    await page.evaluate(() => { window.failInstall = false; });
    await page.getByRole('button', { name: '安装技能', exact: true }).click();
    await page.getByText('已安装 · 待发现', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: '安装技能', exact: true }).isDisabled(), true);
    await page.screenshot({ path: join(output, 'detail-desktop.png'), fullPage: true });
    await page.getByRole('button', { name: '返回工程技能', exact: true }).click();
    await page.getByRole('searchbox', { name: '搜索工程技能' }).fill('nonexistent');
    await page.getByText('没有匹配的工程技能', { exact: true }).waitFor();
    await page.getByRole('button', { name: '清除搜索', exact: true }).click();
    await page.getByRole('button', { name: /handoff/ }).waitFor();
    await open('data', 390); await page.getByRole('button', { name: /handoff/ }).waitFor();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: join(output, 'data-mobile.png'), fullPage: true });
    await page.getByRole('button', { name: /handoff/ }).click();
    await page.getByRole('button', { name: '安装技能', exact: true }).waitFor();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: join(output, 'detail-mobile.png'), fullPage: true });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
